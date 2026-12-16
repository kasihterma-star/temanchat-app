import {sendPush} from './push.js';
// Only the existing MyFlix bot, selected verified users, and their own conversation.
const eligible=`SELECT b.id,u.display_name,human.email AS human_email FROM tc_bots b JOIN users u ON u.id=b.id JOIN tc_bot_recipients r ON r.bot_id=b.id JOIN users human ON human.id=r.user_id WHERE b.id=? AND r.user_id=? AND u.username='myflix_monitor' AND human.email_verified=1 AND b.enabled=1 AND NOT EXISTS(SELECT 1 FROM tc_bot_blocks x WHERE x.bot_id=b.id AND x.user_id=r.user_id)`;
export async function replyMyFlix(env,chatId,botId,userId,body,rate){
 if(!env.MYFLIX_REPORTS)return;
 const db=env.DB;
 // V10 schema is created on first Bot Manager use; normal chats should not fail if absent.
 const bot=await db.prepare(eligible).bind(botId,userId).first();if(!bot)return;
 if(!await db.prepare('SELECT id FROM tc_direct_chats WHERE id=? AND ((user_a=? AND user_b=?) OR (user_a=? AND user_b=?))').bind(chatId,botId,userId,userId,botId).first())return;
 if(!await rate())return;
 let parts;try{parts=await env.MYFLIX_REPORTS.getReport(body,userId,!!(env.TC_CALL_ADMIN_EMAIL&&bot.human_email&&bot.human_email.toLowerCase()===String(env.TC_CALL_ADMIN_EMAIL).trim().toLowerCase()));}catch{parts=['MyFlix: data monitoring sementara tidak tersedia. Coba lagi nanti.'];}
 if(!Array.isArray(parts))return;
 // Recheck the selection and block in each insert; never broadcast the reply.
 const valid=parts.filter(x=>typeof x==='string'&&x.length>0&&x.length<=1000);if(!valid.length)return;
 const bounded=valid.length>60?[...valid.slice(0,59),'Laporan dipotong karena batas pesan. Lihat dashboard untuk seluruh data.']:valid;
 const results=await db.batch(bounded.map(x=>db.prepare(`INSERT INTO tc_direct_messages(chat_id,sender_id,body) SELECT ?,?,? WHERE EXISTS(${eligible}) AND EXISTS(SELECT 1 FROM tc_direct_chats WHERE id=? AND ((user_a=? AND user_b=?) OR (user_a=? AND user_b=?))) RETURNING id`).bind(chatId,botId,x,botId,userId,chatId,botId,userId,userId,botId)));
 const last=results.flatMap(r=>r.results||[]).at(-1);if(last&&env.DB)await sendPush(env,userId,{title:'TemanChat',body:'Pesan baru dari '+bot.display_name,url:'/?chat='+encodeURIComponent(chatId),tag:'tc-message-'+chatId+'-'+last.id,kind:'message',conversationId:chatId,messageId:last.id},86400);
}
