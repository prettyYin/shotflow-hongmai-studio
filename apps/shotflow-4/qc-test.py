import tempfile,runpy,subprocess,os
from pathlib import Path
app=Path(__file__).parent.resolve()
q=runpy.run_path(str(app/'qc-sync.py'))
def mock(route,a):
    if route==q['LIST']:
        assert '"ALL"' in str(a['filtering']).replace("'",'"')
        return {'page_info':{'total_page':2},'ad_material_infos':[{'material_info':{'video_material':{'material_id':9000000000000000000+a['page']},'audit_status':'REJECT' if a['page']==1 else 'PASS'}}]}
    assert a['material_ids']==[9000000000000000001]
    return {'list':[{'material_id':9000000000000000001,'audit_records':[{'reject_reason':['虚构反馈']}]},{'material_id':4,'audit_records':[]}]}
with tempfile.TemporaryDirectory() as d:
    root=Path(d)
    (root/'state.json').write_text('{"workspaceId":"legacy"}','utf8')
    assert q['read_studio_state'](root)['workspaceId']=='legacy'
    (root/'state-v11.json').write_text('{"workspaceId":"demo"}','utf8')
    assert q['read_studio_state'](root)['workspaceId']=='demo'
    f=root/'map.csv'
    f.write_text('account,plan,material,id,taskId\n11,22,9000000000000000001,33,1234567890-abcdef12','utf8')
    m=q['mappings'](f,'11','22')
    for mode in ('all','ad'):
        data=q['sync']('11','22','demo',m,mode,True,mock)
        assert data['items'][0]['reason']=='虚构反馈'
        q['save'](data,root)
    subprocess.run([os.environ.get('SHOTFLOW_TEST_NODE') or str(app.parents[1]/'runtime/node.exe'),'-e',"""
    const read=require('./qc-read'),assert=require('assert');
    (async()=>{const r=(id,w='demo',t)=>read(process.argv[1],w,id,t);
      assert.equal((await r('22')).length,3);
      assert.equal((await r('33')).length,2);
      assert.equal((await r('9000000000000000002'))[0].status,'审核通过');
      assert.equal((await r('22','other')).length,0);
      assert.equal((await r('22','demo','1234567890-abcdef12')).length,2);
      assert.equal((await r('900000000000000000')).length,0);
    })()""",d],cwd=app,check=True)
    print('offline OK')
