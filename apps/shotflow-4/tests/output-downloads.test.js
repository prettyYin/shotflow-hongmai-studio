const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {resolveOutputs}=require('../output-downloads');

test('成片和检查版按任务下载，混入禁用、缺失、越界文件整批拒绝',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shotflow-zip-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const outputs=path.join(root,'outputs');
  fs.mkdirSync(outputs);
  const put=(id,dir=outputs)=>{
    const output=path.join(dir,id+'.mp4');
    fs.writeFileSync(output,id);
    return {id,output};
  };
  const a=put('成片'),b=put('检查版'),c=put('禁用'),d=put('越界',root);
  const resolve=ids=>resolveOutputs(ids,[a,c,d],[{type:'render-batch',result:{previews:[b]}}],
    outputs,f=>!f.endsWith('禁用.mp4'));
  assert.deepEqual(resolve([b.id,a.id,b.id]),[b.output,a.output]);
  for(const id of [c.id,d.id,'未知',b.output])assert.throws(()=>resolve([a.id,id]),/失效/);
  fs.unlinkSync(b.output);
  assert.throws(()=>resolve([b.id]),/失效/);
  assert.throws(()=>resolve([]),/请选择/);
});
