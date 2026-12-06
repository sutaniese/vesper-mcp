import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
export async function fixture(python,options={}) {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'vesper-eval-data-'));
 const generated=spawnSync(python,['-c',String.raw`
import polars as pl,json,sys,zipfile
from pathlib import Path
p=Path(sys.argv[1]); files=[]; rows={}
for config,sizes in [('default',{'train':50,'validation':30,'test':20}),('alternative',{'train':10,'test':10})]:
 offset=0
 for split,size in sizes.items():
  records=[{'text':'Керемет пікір '+str(i),'label':i%2,'language':'kk','group':'user-'+str(i//2),'id':i} for i in range(offset,offset+size)]
  rows[config+'/'+split]=records
  chunks=[records[:25],records[25:]] if size==50 else [records]
  for n,chunk in enumerate(chunks):
   target=p/config/split/f'{n:04}.parquet'; target.parent.mkdir(parents=True,exist_ok=True);pl.DataFrame(chunk).write_parquet(target)
   files.append({'config':config,'split':split,'filename':target.name,'relative':str(target.relative_to(p)),'size':target.stat().st_size,'num_rows':len(chunk)})
  offset+=size
pl.DataFrame(rows['default/train']+rows['default/validation']+rows['default/test']).write_csv(p/'local.csv')
pl.DataFrame({'text':[' Сәлем &amp; әлем ','Сәлем & әлем','Қате','Қате','English','  ','Таза пікір','Таза пікір'],'label':[1,1,0,1,1,0,0,0],'language':['kk','kk','kk','kk','en','kk','kk','kk']}).write_csv(p/'messy.csv')
(p/'bad.csv').write_text('text,label\n"unclosed,1\n',encoding='utf8')
with zipfile.ZipFile(p/'kaggle.zip','w') as z:z.writestr('public.csv','text,label,language\nЖақсы,1,kk\nЖаман,0,kk\nЖақсы пікір,1,kk\nЖаман пікір,0,kk\n')
print(json.dumps({'files':files,'rows':rows}))`,directory],{encoding:'utf8'});
 if(generated.status!==0)throw new Error(generated.stderr);
 const metadata=JSON.parse(generated.stdout);const requests=[];
 const card={id:'vesper-eval/kazakh-sentiment',description:'Kazakh sentiment reviews in Cyrillic with balanced labels',downloads:100,lastModified:'2026-12-01T00:00:00Z',tags:['license:mit','language:kk'],cardData:{license:'mit',language:['kk'],dataset_info:{config_name:'default',splits:[{name:'train',num_examples:50},{name:'validation',num_examples:30},{name:'test',num_examples:20}]}}};
 const unknown={id:'vesper-eval/unlicensed-kazakh-sentiment',description:'Kazakh sentiment',downloads:999999,cardData:{size_categories:['10K<n<100K']},tags:[]};
 let base;
 const server=http.createServer((req,res)=>{
  if(options.handle?.(req,res,{base,directory,metadata,card,unknown}))return;
  const url=new URL(req.url,'http://localhost');requests.push({path:url.pathname,range:req.headers.range});
  const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(url.pathname==='/api/datasets')return json([card,unknown,{id:'vesper-eval/stocks',description:'stock prices',cardData:{license:'apache-2.0'}}]);
  if(url.pathname==='/api/datasets/'+card.id)return json(card);
  if(url.pathname==='/api/datasets/'+unknown.id)return json(unknown);
  if(url.pathname==='/size'){
   if(url.searchParams.get('dataset')===unknown.id)return json({size:{configs:[],splits:[]}});
   const splits=Object.entries(metadata.rows).map(([key,rows])=>({config:key.split('/')[0],split:key.split('/')[1],num_rows:rows.length}));
   return json({size:{splits,configs:[{config:'default',num_rows:100},{config:'alternative',num_rows:20}]}});
  }
  if(url.pathname==='/rows'){const records=metadata.rows[url.searchParams.get('config')+'/'+url.searchParams.get('split')]||[];return json({features:Object.keys(records[0]||{}).map(name=>({name,type:'string'})),rows:records.slice(0,Number(url.searchParams.get('length')||5)).map(row=>({row}))});}
  if(url.pathname==='/parquet'){
   if(url.searchParams.get('dataset')==='vesper-eval/slow'){
    const timer=setTimeout(()=>json({parquet_files:[]}),20000);req.on('close',()=>clearTimeout(timer));return;
   }
   return json({parquet_files:metadata.files.map(f=>({...f,url:base+'/files/'+f.relative}))});
  }
  if(url.pathname==='/datasets/list')return json([{ref:'vesper-eval/public-sentiment',title:'Kazakh sentiment public',subtitle:'Kazakh sentiment text',licenseName:'CC0-1.0',numRows:4,downloadCount:5,lastUpdated:'2026-12-01'}]);
  if(url.pathname==='/datasets/view/vesper-eval/public-sentiment')return json({ref:'vesper-eval/public-sentiment',title:'Kazakh sentiment public',licenseName:'CC0-1.0',numRows:4});
  let file;
  if(url.pathname.startsWith('/files/'))file=path.join(directory,url.pathname.slice('/files/'.length));
  if(url.pathname==='/datasets/download/vesper-eval/public-sentiment')file=path.join(directory,'kaggle.zip');
  if(file&&file.startsWith(directory+path.sep)&&fs.existsSync(file)){
   const data=fs.readFileSync(file);const offset=req.headers.range?Number(req.headers.range.match(/bytes=(\d+)-/)?.[1]||0):0;
   if(offset>=data.length){res.writeHead(416,{'content-range':`bytes */${data.length}`});res.end();return;}
   res.writeHead(offset?206:200,{'content-type':'application/octet-stream','content-length':data.length-offset,...(offset?{'content-range':`bytes ${offset}-${data.length-1}/${data.length}`}:{})});res.end(data.subarray(offset));return;
  }
  return json({error:'not found'},404);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
 return {base,directory,metadata,requests,close:()=>new Promise(resolve=>server.close(resolve)),card,unknown};
}
