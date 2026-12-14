function parseCsv(input){
  if(typeof input!=='string'||Buffer.byteLength(input)>5e6)throw Error('CSV files are limited to 5 MB.');
  const text=input.replace(/^\uFEFF/,'');
  const rows=[];
  let row=[],field='',state='start',finished=false,quoted=false;
  const endField=()=>{
    row.push(quoted||field!==''?field:null);
    field='';state='start';quoted=false;
  };
  const endRow=()=>{
    endField();
    rows.push(row);
    if(rows.length>10001)throw Error('CSV imports are limited to 10,000 rows.');
    row=[];
  };
  for(let i=0;i<text.length;i++){
    const char=text[i];
    finished=false;
    if(state==='quoted'){
      if(char!=='"')field+=char;
      else if(text[i+1]==='"'){field+='"';i++;}
      else state='closed';
      continue;
    }
    if(char===','){endField();continue;}
    if(char==='\r'||char==='\n'){
      if(char==='\r'&&text[i+1]==='\n')i++;
      endRow();finished=true;continue;
    }
    if(state==='closed')throw Error('Unexpected text after a quoted CSV field.');
    if(char==='"'){
      if(state!=='start')throw Error('A CSV quote must start a field.');
      quoted=true;state='quoted';continue;
    }
    field+=char;state='text';
  }
  if(state==='quoted')throw Error('An unterminated quoted CSV field was found.');
  if(text&&!finished)endRow();
  const [columns,...data]=rows;
  if(!columns||columns.some(column=>!column)||new Set(columns).size!==columns.length)
    throw Error('CSV requires a header row with distinct column names.');
  const mismatch=data.findIndex(row=>row.length!==columns.length);
  if(mismatch!==-1)throw Error('CSV record '+(mismatch+2)+' has the wrong number of fields.');
  return {columns,data};
}
const writeCsv=rows=>rows.map(row=>row.map(value=>value===null?'':'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n');
module.exports={parseCsv,writeCsv};
