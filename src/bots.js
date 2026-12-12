import { sendPush } from './push.js';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(error,status=400)=>json({error},status);
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const events=['offline','online','daily','test','custom'];
const schema=[`CREATE TABLE IF NOT EXISTS tc_bots (id TEXT PRIMARY KEY REFERENCES users(id),owner_id TEXT NOT NULL REFERENCES users(id),token_hash TEXT NOT NULL UNIQUE,enabled INTEGER NOT NULL DEFAULT 1,offline INTEGER NOT NULL DEFAULT 1,online INTEGER NOT NULL DEFAULT 1,daily INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS tc_bot_recipients (bot_id TEXT NOT NULL REFERENCES tc_bots(id),user_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(bot_id,user_id))`,
`CREATE TABLE IF NOT EXISTS tc_bot_blocks (bot_id TEXT NOT NULL REFERENCES tc_bots(id),user_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(bot_id,user_id))`,
`CREATE TABLE IF NOT EXISTS tc_bot_events (id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES tc_bots(id),event_key TEXT NOT NULL,kind TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(bot_id,event_key))`,
`CREATE INDEX IF NOT EXISTS tc_bot_events_rate ON tc_bot_events(bot_id,created_at)`];
async function ensure(db){await db.batch(schema.map(s=>db.prepare(s)));}
const parse=async req=>{if(!req.headers.get('content-type')?.includes('application/json'))throw Error('JSON');const raw=await req.text();if(raw.length>12000)throw Error('size');const x=JSON.parse(raw);if(!x||typeof x!=='object'||Array.isArray(x))throw Error('JSON');return x;};
const clean=x=>typeof x==='string'?x.trim():'';
export async function handleBots(req,env,ctx,me,admin,origin){
 const db=env.DB,u=new URL(req.url),p=u.pathname,m=req.method;
 if(p==='/api/bots/send'){
  if(m!=='POST')return fail('Metode tidak diizinkan',405);
  const auth=req.headers.get('Authorization')||'';if(!/^Bearer [a-f0-9]{64}$/.test(auth))return fail('Token tidak valid',401);
  let d;try{d=await parse(req)}catch{return fail('JSON tidak valid')}
  const body=clean(d.body),kind=clean(d.kind),key=clean(d.eventId);if(!body||body.length>1000||!events.includes(kind)||!/^[-a-zA-Z0-9_.:]{1,100}$/.test(key))return fail('Pesan, jenis atau eventId tidak valid');
  await ensure(db);const digest=await hash(auth.slice(7));
  const bot=await db.prepare('SELECT b.*,u.display_name FROM tc_bots b JOIN users u ON u.id=b.id WHERE b.token_hash=?').bind(digest).first();
  if(!bot)return fail('Token tidak valid',401);if(!bot.enabled)return fail('Bot dinonaktifkan',403);
  if(['offline','online','daily'].includes(kind)&&!bot[kind])return json({ok:true,skipped:true,reason:'notifikasi nonaktif'});
  const existing=await db.prepare('SELECT id FROM tc_bot_events WHERE bot_id=? AND event_key=?').bind(bot.id,key).first();if(existing)return json({ok:true,duplicate:true});
  const eventId=crypto.randomUUID();
  // One D1 transaction: authorization, rate limit, chat creation, message delivery.
  const eligible=`FROM tc_bot_recipients r JOIN users u ON u.id=r.user_id WHERE r.bot_id=? AND u.email_verified=1 AND NOT EXISTS(SELECT 1 FROM tc_bot_blocks x WHERE x.bot_id=r.bot_id AND x.user_id=r.user_id) AND NOT EXISTS(SELECT 1 FROM tc_bots b WHERE b.id=r.user_id)`;
  const pair=`CASE WHEN r.user_id<r.bot_id THEN r.user_id||':'||r.bot_id ELSE r.bot_id||':'||r.user_id END`;
  const eventGuard=`EXISTS(SELECT 1 FROM tc_bot_events WHERE id=?)`;
  const results=await db.batch([
   db.prepare(`INSERT INTO tc_bot_events(id,bot_id,event_key,kind) SELECT ?,id,?,? FROM tc_bots WHERE id=? AND token_hash=? AND enabled=1 AND CASE ? WHEN 'offline' THEN offline WHEN 'online' THEN online WHEN 'daily' THEN daily ELSE 1 END=1 AND (SELECT COUNT(*) FROM tc_bot_events WHERE bot_id=? AND created_at>datetime('now','-60 seconds'))<5 ON CONFLICT(bot_id,event_key) DO NOTHING RETURNING id`).bind(eventId,key,kind,bot.id,digest,kind,bot.id),
   db.prepare(`INSERT INTO tc_direct_chats(id,pair_key,user_a,user_b) SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),${pair},min(r.user_id,r.bot_id),max(r.user_id,r.bot_id) ${eligible} AND ${eventGuard} ON CONFLICT(pair_key) DO NOTHING`).bind(bot.id,eventId),
   db.prepare(`INSERT INTO tc_direct_messages(chat_id,sender_id,body) SELECT (SELECT c.id FROM tc_direct_chats c WHERE c.pair_key=${pair}),r.bot_id,? ${eligible} AND ${eventGuard} RETURNING id,chat_id`).bind(body,bot.id,eventId)
  ]);
  if(!results[0].results.length){const dup=await db.prepare('SELECT id FROM tc_bot_events WHERE bot_id=? AND event_key=?').bind(bot.id,key).first();return dup?json({ok:true,duplicate:true}):fail('Batas pengiriman atau konfigurasi berubah',429);}
  const sent=results[2].results||[];
  if(sent.length&&ctx)ctx.waitUntil((async()=>{for(const msg of sent){const c=await db.prepare('SELECT user_a,user_b FROM tc_direct_chats WHERE id=?').bind(msg.chat_id).first();if(c)await sendPush(env,c.user_a===bot.id?c.user_b:c.user_a,{title:'TemanChat',body:'Pesan baru dari '+bot.display_name,url:'/?chat='+encodeURIComponent(msg.chat_id),tag:'tc-message-'+msg.chat_id+'-'+msg.id,kind:'message',conversationId:msg.chat_id,messageId:msg.id},86400);}})());
  return json({ok:true,sent:sent.length});
 }
 if(!me)return fail('Silakan login',401);
 if(m==='POST'&&!origin)return fail('Origin tidak diizinkan',403);
 if(!admin&&!['/api/bots/subscriptions','/api/bots/block'].includes(p))return fail('Khusus administrator',403);
 await ensure(db);
 if(p==='/api/bots/subscriptions'&&m==='GET'){
  const rows=await db.prepare(`SELECT b.id,u.username,u.display_name,EXISTS(SELECT 1 FROM tc_bot_blocks x WHERE x.bot_id=b.id AND x.user_id=?) AS blocked FROM tc_bots b JOIN users u ON u.id=b.id ORDER BY u.username LIMIT 100`).bind(me.id).all();return json({ok:true,bots:rows.results});
 }
 let d={};if(m==='POST'){try{d=await parse(req)}catch{return fail('JSON tidak valid')}}
 if(p==='/api/bots/block'&&m==='POST'){
  if(typeof d.blocked!=='boolean'||!await db.prepare('SELECT id FROM tc_bots WHERE id=?').bind(clean(d.id)).first())return fail('Bot tidak valid');
  await (d.blocked?db.prepare('INSERT INTO tc_bot_blocks(bot_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING'):db.prepare('DELETE FROM tc_bot_blocks WHERE bot_id=? AND user_id=?')).bind(d.id,me.id).run();return json({ok:true});
 }
 if(p==='/api/bots/list'&&m==='GET'){
  const rows=await db.prepare('SELECT b.id,b.enabled,b.offline,b.online,b.daily,u.username,u.display_name FROM tc_bots b JOIN users u ON u.id=b.id WHERE b.owner_id=? ORDER BY u.username').bind(me.id).all();return json({ok:true,bots:rows.results});
 }
 if(p==='/api/bots/create'&&m==='POST'){
  const username=clean(d.username).toLowerCase(),name=clean(d.name);if(!/^[a-z0-9_]{3,24}$/.test(username)||name.length<2||name.length>54)return fail('Nama atau username tidak valid');
  if(await db.prepare('SELECT id FROM users WHERE username=?').bind(username).first())return fail('Username sudah digunakan',409);
  const id=crypto.randomUUID(),secret=token();
  await db.batch([db.prepare('INSERT INTO users(id,username,email,password_hash,display_name,email_verified) VALUES(?,?,?,?,?,1)').bind(id,username,id+'@bots.invalid','BOT_LOGIN_DISABLED',name+' [Bot]'),db.prepare('INSERT INTO tc_bots(id,owner_id,token_hash) VALUES(?,?,?)').bind(id,me.id,await hash(secret))]);return json({ok:true,id,token:secret});
 }
 const id=clean(m==='GET'?u.searchParams.get('id'):d.id);
 if(!id||!await db.prepare('SELECT id FROM tc_bots WHERE id=? AND owner_id=?').bind(id,me.id).first())return fail('Bot tidak ditemukan',404);
 if(p==='/api/bots/recipients'&&m==='GET'){
  const q=clean(u.searchParams.get('q')).toLowerCase();if(q&&!/^[a-z0-9_]{1,24}$/.test(q))return fail('Cari dengan username');
  const rows=await db.prepare(`SELECT u.id,u.username,u.display_name,EXISTS(SELECT 1 FROM tc_bot_recipients r WHERE r.bot_id=? AND r.user_id=u.id) AS selected FROM users u WHERE u.email_verified=1 AND NOT EXISTS(SELECT 1 FROM tc_bots b WHERE b.id=u.id) AND (u.username LIKE ? OR EXISTS(SELECT 1 FROM tc_bot_recipients r WHERE r.bot_id=? AND r.user_id=u.id)) ORDER BY selected DESC,u.username LIMIT 50`).bind(id,q+'%',id).all();return json({ok:true,users:rows.results});
 }
 if(p==='/api/bots/recipients'&&m==='POST'){
  if(!Array.isArray(d.users)||d.users.length>10||d.users.some(x=>typeof x!=='string'))return fail('Maksimal 10 akun');const users=[...new Set(d.users)];
  for(const user of users){if(!await db.prepare('SELECT id FROM users WHERE id=? AND email_verified=1 AND NOT EXISTS(SELECT 1 FROM tc_bots WHERE id=?)').bind(user,user).first())return fail('Penerima tidak valid');}
  await db.batch([db.prepare('DELETE FROM tc_bot_recipients WHERE bot_id=?').bind(id),...users.map(user=>db.prepare('INSERT INTO tc_bot_recipients(bot_id,user_id) VALUES(?,?)').bind(id,user))]);return json({ok:true});
 }
 if(p==='/api/bots/settings'&&m==='POST'){
  if(['enabled','offline','online','daily'].some(k=>typeof d[k]!=='boolean'))return fail('Pengaturan tidak valid');await db.prepare('UPDATE tc_bots SET enabled=?,offline=?,online=?,daily=? WHERE id=? AND owner_id=?').bind(+d.enabled,+d.offline,+d.online,+d.daily,id,me.id).run();return json({ok:true});
 }
 if(p==='/api/bots/rotate'&&m==='POST'){
  const secret=token();await db.prepare('UPDATE tc_bots SET token_hash=? WHERE id=? AND owner_id=?').bind(await hash(secret),id,me.id).run();return json({ok:true,token:secret});
 }
 if(p==='/api/bots/history'&&m==='GET'){
  const rows=await db.prepare('SELECT event_key,kind,created_at FROM tc_bot_events WHERE bot_id=? ORDER BY created_at DESC LIMIT 50').bind(id).all();return json({ok:true,events:rows.results});
 }
 return fail('Endpoint tidak ditemukan',404);
}
