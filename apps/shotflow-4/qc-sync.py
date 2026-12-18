"""Only GET; no video upload, OAuth secrets or advertising writes."""
import argparse,csv,hashlib,json,os,re,time,sys,uuid
from urllib import request,parse
from pathlib import Path
from datetime import datetime,timezone
ROOT=Path(os.environ.get('SHOTFLOW_DATA_ROOT') or Path(__file__).resolve().parents[2]/'data'/'shotflow')

def read_studio_state(root=ROOT):
    current=root/'state-v11.json'
    source=current if current.is_file() else root/'state.json'
    return json.loads(source.read_text('utf-8-sig'))

BASE='https://api.oceanengine.com/open_api/v1.0/qianchuan/'
LIST='uni_promotion/ad/material/get/'
DETAIL='ad/material/suggestion/'
class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None
def ident(x):
    s=str(x)
    if not re.fullmatch('[1-9][0-9]{0,19}',s):raise ValueError('编号需为完整数字，不能用科学计数法')
    return s
def call(route,args):
    if route not in (LIST,DETAIL):raise ValueError('不支持的接口')
    token=os.environ.get('SHOTFLOW_QC_ACCESS_TOKEN')
    if not token:raise ValueError('等待 IT 为同步进程提供授权')
    q=parse.urlencode({k:json.dumps(v,separators=(',',':')) if isinstance(v,(dict,list)) else v for k,v in args.items()})
    req=request.Request(BASE+route+'?'+q,headers={'Access-Token':token},method='GET')
    try:
        with request.build_opener(NoRedirect()).open(req,timeout=25) as resp:
            obj=json.loads(resp.read(16*1024*1024))
    except Exception:raise ValueError('网络或授权异常，请检查连接和授权有效期') from None
    if str(obj.get('code'))!='0':
        raise ValueError('官方接口返回错误码 '+str(obj.get('code'))[:15]+'，请核对权限和计划类型')
    return obj['data']
def mappings(path,account,plan):
    out={}
    if not path:return out
    with open(path,encoding='utf-8-sig',newline='') as f:
        for x in csv.DictReader(f):
            if ident(x['account'])!=account or ident(x['plan'])!=plan:raise ValueError('清单存在其他账户或计划')
            mid=ident(x['material'])
            if mid in out:raise ValueError('清单素材编号重复')
            tid=x.get('taskId','').strip()
            if tid and not re.fullmatch(r'[0-9]{10,}-[a-f0-9]{8}',tid):raise ValueError('镜策任务编号无效')
            out[mid]={'id':ident(x['id']) if x.get('id') else '', 'taskId':tid}
    if not out:raise ValueError('映射表为空')
    return out
def sync(account,plan,workspace,links,mode,detail,get=call):
    args=dict(advertiser_id=ident(account),ad_id=ident(plan))
    rows={};warnings=[]
    if mode=='all':
        for page in range(1,101):
            d=get(LIST,dict(args,filtering=dict(material_type='VIDEO',material_status='ALL'),page=page,page_size=100))
            for item in d['ad_material_infos']:
                info=item.get('material_info') or {}
                v=info.get('video_material') or {}
                if not v.get('material_id'):continue
                mid=ident(v['material_id'])
                status=info.get('audit_status') or item.get('audit_status')
                state={'PASS':'审核通过','IN_PROGRESS':'审核中','REJECT':'审核不通过'}.get(status,'状态待核对')
                if mid in rows and rows[mid]['status']!=state:raise ValueError('同一素材状态冲突，请重新同步')
                rows[mid]=dict(status=state,videoId=str(v.get('video_id') or ''),title=str(v.get('title') or '')[:200])
            pi=d['page_info']
            if page>=int(pi['total_page']):break
            time.sleep(.3)
        else:raise ValueError('超过单次查询上限，未覆盖旧结果')
    for mid in links:rows.setdefault(mid,dict(status='列表未返回，待核对' if mode=='all' else '仅查询审核建议'))
    if mode=='ad' and not links:raise ValueError('指定素材查询需要映射清单')
    if detail or mode=='ad':
        targets=[m for m,r in rows.items() if r['status'] not in ('审核通过','审核中')]
        for i in range(0,len(targets),10):
            part=targets[i:i+10]
            try:
                suggestions=get(DETAIL,dict(args,material_ids=[int(m) for m in part]))['list']
                for item in suggestions:
                    mid=ident(item['material_id'])
                    if mid not in part:continue
                    reasons=[s for rec in item.get('audit_records') or [] for s in (rec.get('reject_reason') if isinstance(rec.get('reject_reason'),list) else []) if isinstance(s,str) and s.strip()]
                    if reasons:rows[mid]['reason']='\n'.join(dict.fromkeys(reasons))
                time.sleep(.3)
            except (ValueError,KeyError,TypeError):
                warnings.append('审核建议未完整获取，需核对计划类型、权限及接口字段');break
    now=datetime.now(timezone.utc).isoformat()
    return dict(account=account,plan=plan,workspace=workspace,mode=mode,readDate=now,warnings=warnings,
        items=[dict(account=account,plan=plan,material=m,**links.get(m,{}),**r) for m,r in rows.items()])
def correlate(data,state):
    versions={str(t.get('id')):t for t in state.get('tasks',[]) if t.get('type')=='content-review-repair' and t.get('workspaceId')==data['workspace']}
    for row in data['items']:
        m=re.fullmatch(r'SF-(\d{10,}-[0-9a-f]{8})(?:\.mp4)?',row.get('title','').strip(),re.I)
        if not m:continue
        key=m[1].lower()
        t=versions.get(key)
        if not t:continue
        tid=t.get('reviewTaskId','')
        if not re.fullmatch(r'\d{10,}-[0-9a-f]{8}',tid):continue
        if row.get('taskId') and row['taskId']!=tid:
            row['matchNote']='标题与人工映射冲突，请核对版本'
            continue
        row['candidateTask']=tid
        row['matchNote']='文件名匹配候选 SF-'+key+'，请核对素材 ID 与版本'
def save(data,root=ROOT):
    folder=root/'qc-readonly'/hashlib.sha256(data['workspace'].encode()).hexdigest()
    folder.mkdir(parents=True,exist_ok=True)
    name=data['account']+'-'+data['plan']+'-'+data['mode']
    dest=folder/(name+'.json')
    if dest.exists() and not data['items'] and json.loads(dest.read_text('utf8'))['items']:
        raise ValueError('本轮无数据，保留上次快照')
    tmp=folder/(uuid.uuid4().hex+'.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False),'utf8')
    os.replace(tmp,dest)
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('account');p.add_argument('plan');p.add_argument('--map');p.add_argument('--mode',choices=['all','ad'],required=True)
    p.add_argument('--details',action='store_true');p.add_argument('--rounds',type=int,default=1,choices=range(1,13))
    a=p.parse_args()
    try:
        workspace=read_studio_state().get('workspaceId') or 'default'
        for n in range(a.rounds):
            links=mappings(a.map,a.account,a.plan)
            d=sync(a.account,a.plan,workspace,links,a.mode,a.details)
            correlate(d,read_studio_state())
            save(d)
            print('已查回',len(d['items']),'条',*d['warnings'],flush=True)
            if d['warnings'] or n+1==a.rounds:break
            time.sleep(300)
    except Exception as e:
        print(str(e) if type(e)==ValueError else '未完成同步，请核对清单、工作区或响应结构');sys.exit(1)
