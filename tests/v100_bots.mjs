import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleBots } from '../src/bots.js';
const sql=new DatabaseSync(':memory:');sql.exec(`PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT UNIQUE,email TEXT UNIQUE,password_hash TEXT,display_name TEXT,email_verified INTEGER);CREATE TABLE tc_direct_chats(id TEXT PRIMARY KEY,pair_key TEXT UNIQUE,user_a TEXT REFERENCES users(id),user_b TEXT REFERENCES users(id),created_at TEXT DEFAULT CURRENT_TIMESTAMP);CREATE TABLE tc_direct_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id TEXT REFERENCES tc_direct_chats(id),sender_id TEXT REFERENCES users(id),body TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);INSERT INTO users VALUES('a','admin','a@example.com','x','Admin',1),('b','budi','b@example.com','x','Budi',1),('c','cici','c@example.com','x','Cici',1),('d','dina','d@example.com','x','Dina',1);`);
function wrap(q,args=[]){const all=()=>({results:sql.prepare(q).all(...args)});return {bind:(...a)=>wrap(q,a),first:async()=>sql.prepare(q).get(...args)||null,all:async()=>all(),run:async()=>sql.prepare(q).run(...args),execute:()=>{if(/RETURNING|^SELECT/i.test(q.trim()))return all();sql.prepare(q).run(...args);return {results:[]}}};}
const db={prepare:wrap,batch:async stmts=>{sql.exec('BEGIN');try{const r=stmts.map(s=>s.execute());sql.exec('COMMIT');return r}catch(e){sql.exec('ROLLBACK');throw e}}};
const env={DB:db};const admin={id:'a'},user={id:'b'};
async function call(path,data,me=admin,isAdmin=true,secret=null,origin=true){const req=new Request('https://chat.ege.my.id/api/bots/'+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',...(secret?{Authorization:'Bearer '+secret}:{})},...(data?{body:JSON.stringify(data)}:{})});const r=await handleBots(req,env,null,me,isAdmin,origin);return {status:r.status,...await r.json()};}
assert.equal((await call('create',{name:'Test',username:'test'},user,false)).status,403);
assert.equal((await call('create',{name:'Test',username:'test'},admin,true,null,false)).status,403);
const b=await call('create',{name:'MyFlix Monitor',username:'myflix_monitor'});assert.equal(b.status,200);assert.match(b.token,/^[a-f0-9]{64}$/);assert.equal(sql.prepare('SELECT password_hash FROM users WHERE id=?').get(b.id).password_hash,'BOT_LOGIN_DISABLED');assert.notEqual(sql.prepare('SELECT token_hash FROM tc_bots').get().token_hash,b.token);
assert.equal((await call('recipients',{id:b.id,users:['b','c']})).status,200);
assert.equal((await call('recipients?id='+b.id,null)).users.filter(x=>x.selected).length,2);
const send=(key,kind='offline',secret=b.token)=>call('send',{body:'Server test',kind,eventId:key},null,false,secret);
assert.equal((await send('1','offline','0'.repeat(64))).status,401);
assert.equal((await send('1')).sent,2);assert.equal((await send('1')).duplicate,true);
assert.equal(sql.prepare('SELECT count(*) n FROM tc_direct_messages').get().n,2);
assert.equal((await call('block',{id:b.id,blocked:true},user,false)).status,200);
assert.equal((await send('2')).sent,1);assert.equal((await send('3','daily')).skipped,true);
assert.equal((await call('settings',{id:b.id,enabled:true,offline:false,online:true,daily:true})).status,200);
assert.equal((await send('4')).skipped,true);assert.equal((await send('5','daily')).sent,1);
const rotated=await call('rotate',{id:b.id});assert.equal((await send('6','online')).status,401);assert.equal((await send('6','online',rotated.token)).sent,1);
assert.equal((await send('7','online',rotated.token)).sent,1);assert.equal((await send('8','online',rotated.token)).status,429);
assert.equal(sql.prepare('SELECT count(*) n FROM tc_direct_messages').get().n,6);
assert.equal(sql.prepare('SELECT count(*) n FROM tc_direct_chats WHERE user_a=\'d\' OR user_b=\'d\'').get().n,0);
console.log('PASS V10 bot authorization, CSRF, selected recipients, SQLite atomic send, idempotency, block, settings, rotation, rate limit');
