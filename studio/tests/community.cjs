const {_electron}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {randomBytes}=require('node:crypto');
(async()=>{
  const out=process.env.STUDIO_TEST_OUTPUT||path.join(__dirname,'../test-output');
  await fs.mkdir(out,{recursive:true});
  const data=await fs.mkdtemp(path.join(out,'community-'));
  const env={...process.env,PHYDB_STUDIO_TEST_DATA:data,PHYDB_INSTANCE:'accept-'+randomBytes(6).toString('hex')};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await _electron.launch({executablePath:env.STUDIO_EXE,args:env.STUDIO_WSL_TEST?['--disable-gpu']:[],env});
  const page=await app.firstWindow();
  page.setDefaultTimeout(22000);
  const form=page.locator('.local-server');
  const click=name=>form.getByRole('button',{name,exact:true}).click();
  const pwd='x %$'+randomBytes(18).toString('hex');
  try{
    await page.locator('#studio-language').selectOption('zh-CN');
    await form.getByText('创建并连接',{exact:true}).waitFor();
    assert.equal(await page.locator('.guide-heading p').textContent(),'PhyDB Community 1.0');
    assert.doesNotMatch(await page.locator('.app').innerText(),/PostgreSQL|1\.15/);
    await page.screenshot({path:path.join(out,'Community.png')});
    await form.locator('input').first().fill(pwd);
    await form.locator('input').last().fill(pwd+'x');
    await click('创建并连接');
    await form.getByRole('alert').waitFor();
    await form.locator('input').last().fill(pwd);
    await click('创建并连接');
    await page.locator('.status-server').getByText('PhyDB 1.0',{exact:true}).waitFor();
    const query=sql=>page.evaluate(sql=>window.studio.run({sql,params:[],stream:false}),sql);
    const role=await query('select current_user, current_database(), rolsuper from pg_roles where rolname=current_user');
    assert.deepEqual(role.data.sets[0].rows[0],['phydb','phydb',false]);
    assert.equal((await query('create table saved_test (x int); insert into saved_test values (42)')).ok,true);
    const attempt=await query('delete from phydb_evidence._heads where false');
    assert.equal(attempt.ok,false);
    const stop=async()=>{
      await form.locator('button').first().click();
      await click('停止服务');
      await click('确认停止');
      await form.getByText('启动并连接',{exact:true}).waitFor();
    };
    await stop();
    await form.locator('input').first().fill(pwd);
    await click('启动并连接');
    await page.locator('.status-server').getByText('PhyDB 1.0',{exact:true}).waitFor();
    assert.equal((await query('select x from saved_test')).data.sets[0].rows[0][0],42);
    await stop();
    console.log('Community passed: first run, confirmation, private role, evidence write denial, stop, restart and data persistence.');
  }catch(e){
    console.error(await form.innerText({timeout:2000}).catch(()=>''));throw e;
  }finally{
    await page.evaluate(async()=>{await window.studio.disconnect();await window.studio.localServer({action:'stop'});}).catch(()=>{});
    await app.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
