"""Read a local company audit export. No credentials, remote calls or workbook writes."""
import csv, io, json, re, sys, zipfile, hashlib, datetime
from pathlib import Path
from xml.etree import ElementTree as XML

def sheet_rows(data):
    if not data.startswith(b'PK'):
        text = data.decode('utf-8-sig')
        yield from enumerate(csv.reader(io.StringIO(text)), 1)
        return
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        if sum(x.file_size for x in z.infolist()) > 96*1024*1024:
            raise ValueError('解压后表格过大，请先仅导出审核工作表。')
        strings = []
        if 'xl/sharedStrings.xml' in z.namelist():
            strings = [''.join(t.text or '' for t in x.iterfind('.//{*}t')) for x in XML.fromstring(z.read('xl/sharedStrings.xml'))]
        with z.open('xl/worksheets/sheet1.xml') as f:
            for _, row in XML.iterparse(f):
                if not row.tag.endswith('}row'):
                    continue
                cells = ['']*128
                for c in row.findall('{*}c'):
                    ix = 0
                    for ch in re.match('[A-Z]+', c.get('r')).group():
                        ix = ix*26 + ord(ch)-64
                    if ix > len(cells): continue
                    v = c.findtext('{*}v') or ''
                    if c.get('t') == 's': v = strings[int(v)]
                    elif c.get('t') == 'inlineStr': v = ''.join(t.text or '' for t in c.iterfind('.//{*}t'))
                    cells[ix-1] = v
                yield int(row.get('r')), cells
                row.clear()

def read(data, target):
    rows = sheet_rows(data)
    _, head = next(rows)
    fields = {str(k).strip().lower(): i for i,k in enumerate(head) if k}
    if not fields.keys() & {'成片id','成片编号','公司成片编号'} or not fields.keys() & {'拒绝原因','拒审原因','审核状态','平台拒审原文','反馈原文'}:
        raise ValueError('第一张表首行需要成片ID及拒绝原因或审核状态，支持 XLSX 或 UTF-8 CSV。')
    ids, matches, count = set(), [], 0
    for n, row in rows:
        def get(*keys):
            for k in keys:
                i = fields.get(k)
                if i is not None and i<len(row) and row[i].strip(): return row[i].strip()
            return ''
        cid = get('成片id','成片编号','公司成片编号')
        if not cid: continue
        count += 1
        ids.add(cid)
        if cid != target: continue
        reason = get('拒绝原因','拒审原因','平台拒审原文','反馈原文')
        added = get('反馈时间','添加时间','审核时间')
        if re.fullmatch(r'\d{5}(\.\d+)?',added):
            added = str(datetime.datetime(1899,12,30)+datetime.timedelta(days=float(added))).split('.')[0]
        matches.append(dict(row=n, id=cid, title=get('成片标题','标题'), product=get('商品','商品名称'),
            version=get('版本','成片版本'), account=get('广告账户','账户id','账户'), plan=get('计划id','计划编号'),
            material=get('素材id','素材编号'), status=get('审核状态') or ('有拒绝原因记录' if reason else '未提供'),
            source=get('审核来源类型','审核来源'), reason=reason, date=added, uploaded=get('上传时间')))
    return dict(count=count,unique=len(ids),items=sorted(matches,key=lambda x:x['date'],reverse=True),digest=hashlib.sha256(data).hexdigest())

if __name__ == '__main__':
    try:
        target=sys.argv[1]
        data=Path(sys.argv[2]).read_bytes() if len(sys.argv)>2 else sys.stdin.buffer.read()
        if len(data)>12*1024*1024: raise ValueError('单份表格请控制在 12 MB 内。')
        print(json.dumps(read(data,target),ensure_ascii=False))
    except Exception as exc:
        print(json.dumps(dict(error=str(exc) if type(exc) is ValueError else '表格读取失败，请选未加密的 XLSX 或 UTF-8 CSV，第一张表首行应为字段名。'),ensure_ascii=False))
