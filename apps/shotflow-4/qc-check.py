import runpy,re,sys,os
from pathlib import Path
if not os.getenv('SHOTFLOW_QC_ACCESS_TOKEN'):sys.exit('尚未授权')
account=input('千川账户 ID ').strip()
plan=input('全域计划 ID ').strip()
if not all(re.fullmatch('[1-9][0-9]{0,19}',s) for s in (account,plan)):sys.exit('请填写完整数字编号')
if input('仅查询此计划素材及审核建议，结果保存在本机。输入 Y 开始 ').strip().upper()!='Y':sys.exit()
sys.argv=['qc-sync.py',account,plan,'--mode','all','--details']
runpy.run_path(str(Path(__file__).with_name('qc-sync.py')),run_name='__main__')
