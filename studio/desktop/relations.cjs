const {escapeIdentifier:quote}=require('pg');
const Cursor=require('pg-cursor');
const {parseCsv,writeCsv}=require('./table-csv.cjs');
const tableKinds=['r','p'];
const objectKinds=['r','p','v','m','f'];
const types=new Set(['smallint','integer','bigint','numeric','real','double precision','text','varchar(255)','boolean','date','timestamp with time zone','uuid','jsonb','bytea']);
const managedSchema=schema=>schema==='information_schema'||schema==='phydb_evidence'||schema.startsWith('pg_');
function name(value){
  if(typeof value!=='string'||!value||value.includes('\0')||Buffer.byteLength(value)>63)throw Error('Use a non-empty database object name of at most 63 UTF-8 bytes.');
  return value;
}
function relationName(ref){return quote(name(ref.schema))+'.'+quote(name(ref.name));}
function range(value,min,max){
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Invalid page range.');
  return value;
}
function requireProfile(session,ref){
  if(!session.info||!ref||ref.profileId!==session.profile?.id)throw Error('Connect to the PhyDB profile that owns this tab.');
}
async function describe(client,ref){
  const {rows:[relation]}=await client.query(`
    SELECT c.oid::text AS oid,c.relkind AS kind,pg_catalog.obj_description(c.oid,'pg_class') AS comment,
           pg_catalog.pg_total_relation_size(c.oid)::text AS bytes,
           pg_catalog.has_table_privilege(c.oid,'DELETE') AS deletable
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind=ANY($3::"char"[])
  `,[name(ref.schema),name(ref.name),objectKinds]);
  if(!relation)throw Error('This database object no longer exists.');
  const {rows:columns}=await client.query(`
    SELECT a.attname AS name,pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,
           a.attnotnull AS required,a.attidentity AS identity,a.attgenerated AS generated,
           pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default,
           pg_catalog.col_description(a.attrelid,a.attnum) AS comment,
           pg_catalog.has_column_privilege(a.attrelid,a.attnum,'SELECT') AS readable,
           pg_catalog.has_column_privilege(a.attrelid,a.attnum,'UPDATE') AS updatable,
           pg_catalog.has_column_privilege(a.attrelid,a.attnum,'INSERT') AS insertable,
           COALESCE(array_position(pk.conkey,a.attnum),0) AS key
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid=a.attrelid AND pk.contype='p'
    WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum
  `,[relation.oid]);
  const primaryKey=columns.filter(column=>column.key>0).sort((a,b)=>a.key-b.key).map(column=>column.name);
  const writable=tableKinds.includes(relation.kind)&&!managedSchema(ref.schema);
  return {...relation,columns,primaryKey,writable,deletable:writable&&relation.deletable};
}

function metadata(session,ref){
  requireProfile(session,ref);
  return session.run(async client=>{
    const detail=await describe(client,ref);
    const {rows:indexes}=await client.query(`
      SELECT irel.relname AS name,i.indisprimary AS primary,i.indisunique AS unique,pg_catalog.pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class irel ON irel.oid=i.indexrelid
      WHERE i.indrelid=$1::oid ORDER BY irel.relname
    `,[detail.oid]);
    const {rows:constraints}=await client.query(`
      SELECT conname AS name,contype AS kind,pg_catalog.pg_get_constraintdef(oid) AS definition
      FROM pg_catalog.pg_constraint WHERE conrelid=$1::oid ORDER BY conname
    `,[detail.oid]);
    const {rows:[view]}=await client.query('SELECT pg_catalog.pg_get_viewdef($1::oid,true) AS definition',[detail.oid]);
    return {...detail,indexes,constraints,definition:view.definition||null};
  });
}

function readQuery(ref,detail,limit,offset,trackRows){
  const columns=detail.columns.filter(column=>column.readable);
  if(!columns.length)throw Error('No columns in this object are readable.');
  const allowed=new Set(columns.map(column=>column.name));
  const track=trackRows&&detail.writable&&detail.primaryKey.length>0&&detail.primaryKey.every(key=>allowed.has(key));
  const values=[], {filter,sort}=ref;
  let where='';
  if(filter){
    if(!allowed.has(filter.column))throw Error('The selected filter column is unavailable.');
    const column='r.'+quote(filter.column);
    if(filter.operator==='null')where=column+' IS NULL';
    else if(typeof filter.value==='string'){
      values.push(filter.value);
      if(filter.operator==='equals')where=column+'=$1';
      else if(filter.operator==='contains')where='strpos('+column+'::text,$1)>0';
      else throw Error('Unsupported filter operator.');
    }else throw Error('Enter a filter value.');
  }
  if(sort&&(!allowed.has(sort.column)||!['asc','desc'].includes(sort.direction)))throw Error('Invalid sort column or direction.');
  const order=sort?['r.'+quote(sort.column)+' '+sort.direction.toUpperCase()]:[];
  order.push(...detail.primaryKey.filter(key=>allowed.has(key)&&key!==sort?.column).map(key=>'r.'+quote(key)+' ASC'));
  const fields=columns.map(column=>'r.'+quote(column.name)+'::text');
  if(track)fields.push('r.xmin::text','r.tableoid::text');
  values.push(limit,offset);
  const text='SELECT '+fields.join(', ')+' FROM '+relationName(ref)+' r'+(where?' WHERE '+where:'')+
    (order.length?' ORDER BY '+order.join(', '):'')+' LIMIT $'+(values.length-1)+' OFFSET $'+values.length;
  return {columns,track,query:{text,values,rowMode:'array'}};
}

function page(session,ref){
  requireProfile(session,ref);
  const limit=range(ref.limit,1,500), offset=range(ref.offset,0,1000000000);
  return session.run(async client=>{
    const detail=await describe(client,ref);
    const projection=readQuery(ref,detail,limit+1,offset,true);
    const {rows}=await client.query(projection.query);
    const columns=projection.columns.map(column=>column.name);
    const keyPositions=detail.primaryKey.map(key=>columns.indexOf(key));
    return {
      columns,more:rows.length>limit,
      rows:rows.slice(0,limit).map(row=>({
        values:row.slice(0,columns.length),
        token:projection.track?{oid:detail.oid,key:keyPositions.map(position=>row[position]),xmin:row.at(-2),tableoid:row.at(-1)}:null
      }))
    };
  });
}

function exportTable(session,ref){
  requireProfile(session,ref);
  return session.run(async client=>{
    const detail=await describe(client,ref);
    const projection=readQuery(ref,detail,20001,0,false);
    const {text,values}=projection.query;
    const cursor=client.query(new Cursor(text,values,{rowMode:'array'}));
    const chunks=[writeCsv([projection.columns.map(column=>column.name)])];
    let count=0, bytes=Buffer.byteLength(chunks[0]);
    try{
      for(;;){
        const rows=await cursor.read(250);
        if(!rows.length)break;
        count+=rows.length;
        if(count>20000)throw Error('The export exceeds 20,000 rows. Apply a filter and try again.');
        const chunk=writeCsv(rows);
        bytes+=Buffer.byteLength(chunk)+2;
        if(bytes>40e6)throw Error('The export exceeds 40 MB. Apply a filter and try again.');
        chunks.push(chunk);
      }
      return chunks.join('\r\n');
    }finally{await cursor.close();}
  });
}
function tableWrite(session,ref,work){
  requireProfile(session,ref);
  if(managedSchema(name(ref.schema)))throw Error('This schema is read-only in the table editor.');
  return session.run(async client=>{
    if(session.state==='E')throw Error('Roll back the failed transaction before editing rows.');
    const nested=session.state==='T';
    const savepoint='phydb_studio_table_edit';
    await client.query(nested?'SAVEPOINT '+savepoint:'BEGIN');
    try{
      const detail=await describe(client,ref);
      if(!detail.writable)throw Error('This database object is read-only in the table editor.');
      if(detail.oid!==ref.oid)throw Error('The table definition changed. Refresh before saving.');
      const result=await work(client,detail);
      await client.query(nested?'RELEASE SAVEPOINT '+savepoint:'COMMIT');
      return result;
    }catch(error){
      if(nested){
        await client.query('ROLLBACK TO SAVEPOINT '+savepoint);
        await client.query('RELEASE SAVEPOINT '+savepoint);
      }else if(session.client===client){
        await client.query('ROLLBACK');
      }
      throw error;
    }
  });
}

function allowedFields(detail,mode,fields){
  if(!Array.isArray(fields)||fields.length>detail.columns.length)throw Error('Invalid table fields.');
  const names=new Set();
  for(const field of fields){
    const column=detail.columns.find(c=>c.name===field.name);
    if(!column||names.has(field.name)||column.generated||column.identity==='a'||
       (mode==='update'?!column.updatable:!column.insertable)||
       (typeof field.value!=='string'&&field.value!==null))
      throw Error('One of the columns cannot be edited.');
    names.add(field.name);
  }
  return fields;
}

function rowGuard(detail,token,values){
  const key=detail.primaryKey;
  if(!key.length||!token||token.oid!==detail.oid||!Array.isArray(token.key)||key.length!==token.key.length||
     token.key.some(value=>typeof value!=='string')||!/^\d+$/.test(token.xmin)||!/^\d+$/.test(token.tableoid))
    throw Error('Select a row with a current primary key before changing it.');
  const qualifiers=key.map((column,i)=>'r.'+quote(column)+'=$'+values.push(token.key[i]));
  qualifiers.push('r.xmin=$'+values.push(token.xmin)+'::xid','r.tableoid=$'+values.push(token.tableoid)+'::oid');
  return ' WHERE '+qualifiers.join(' AND ');
}

function changeRow(session,ref){
  const {mode}=ref;
  if(!['insert','update','delete'].includes(mode))throw Error('Unsupported row operation.');
  return tableWrite(session,ref,async(client,detail)=>{
    const qualified=relationName(ref);
    const fields=mode==='delete'?[]:allowedFields(detail,mode,ref.fields);
    const values=fields.map(field=>field.value);
    let sql;
    if(mode==='insert'){
      sql='INSERT INTO '+qualified+(fields.length?' ('+fields.map(field=>quote(field.name)).join(', ')+') VALUES ('+
        fields.map((_,i)=>'$'+(i+1)).join(', ')+')':' DEFAULT VALUES');
    }else if(mode==='delete'){
      if(!detail.deletable)throw Error('The connected user cannot delete rows from this table.');
      sql='DELETE FROM '+qualified+' r'+rowGuard(detail,ref.token,values);
    }else{
      if(!fields.length)throw Error('Change a value before saving.');
      sql='UPDATE '+qualified+' r SET '+fields.map((field,i)=>quote(field.name)+'=$'+(i+1)).join(', ')+rowGuard(detail,ref.token,values);
    }
    const {rowCount}=await client.query(sql,values);
    if(rowCount!==1)throw Error('The row changed or was removed. Refresh the table before editing it again.');
    return {count:rowCount};
  });
}

function validateImport(detail,source){
  const parsed=parseCsv(source);
  if(!parsed.data.length)throw Error('This CSV has no data rows.');
  allowedFields(detail,'insert',parsed.columns.map(name=>({name,value:null})));
  return parsed;
}
function previewImport(session,ref){
  requireProfile(session,ref);
  return session.run(async client=>{
    const detail=await describe(client,ref);
    if(!detail.writable||detail.oid!==ref.oid)throw Error('This table cannot accept a CSV import.');
    const parsed=validateImport(detail,ref.source);
    return {columns:parsed.columns,rows:parsed.data.slice(0,12),count:parsed.data.length};
  });
}
function importTable(session,ref){
  return tableWrite(session,ref,async(client,detail)=>{
    const {columns,data}=validateImport(detail,ref.source);
    const prefix='INSERT INTO '+relationName(ref)+' ('+columns.map(quote).join(', ')+') VALUES ';
    const batchSize=Math.min(250,Math.floor(30000/columns.length));
    for(let offset=0;offset<data.length;offset+=batchSize){
      const params=[];
      const items=data.slice(offset,offset+batchSize).map(row=>'('+row.map(value=>'$'+params.push(value)).join(', ')+')');
      await client.query(prefix+items.join(', '),params);
    }
    return {count:data.length};
  });
}

function designSql(ref){
  const schema=name(ref.schema);
  if(managedSchema(schema))throw Error('This schema is read-only in the table editor.');
  if(ref.action==='schema')return 'CREATE SCHEMA '+quote(schema)+';';
  if(ref.action==='rename')return 'ALTER TABLE '+relationName(ref)+' RENAME TO '+quote(name(ref.newName))+';';
  if(ref.action==='index'){
    const columns=ref.indexColumns;
    if(!Array.isArray(columns)||!columns.length||columns.length>32||new Set(columns).size!==columns.length)
      throw Error('Choose 1 to 32 distinct index columns.');
    const keys=columns.map(column=>quote(name(column))).join(', ');
    return 'CREATE '+(ref.unique===true?'UNIQUE ':'')+'INDEX '+quote(name(ref.newName))+' ON '+relationName(ref)+' ('+keys+');';
  }
  if(!['table','column'].includes(ref.action)||!Array.isArray(ref.columns)||!ref.columns.length||ref.columns.length>100)
    throw Error('Enter at least one field.');
  const keys=new Set();
  const primary=[];
  const definitions=ref.columns.map(column=>{
    const col=name(column.name);
    if(keys.has(col)||!types.has(column.type))throw Error('Use distinct field names and select a supported type.');
    keys.add(col);
    if(column.primary)primary.push(quote(col));
    return quote(col)+' '+column.type+(column.required?' NOT NULL':'');
  });
  if(ref.action==='column'){
    if(definitions.length!==1||primary.length)throw Error('Add one field at a time.');
    return 'ALTER TABLE '+relationName(ref)+' ADD COLUMN '+definitions[0]+';';
  }
  if(primary.length)definitions.push('PRIMARY KEY ('+primary.join(', ')+')');
  return 'CREATE TABLE '+relationName(ref)+' (\n  '+definitions.join(',\n  ')+'\n);';
}
async function applyDesign(session,ref){
  requireProfile(session,ref);
  const sql=designSql(ref);
  if(ref.action==='column'){
    await tableWrite(session,ref,client=>client.query(sql));
  }else await session.execute({sql});
  return {sql};
}

module.exports={metadata,page,exportTable,changeRow,previewImport,importTable,designSql,applyDesign};
