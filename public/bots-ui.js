'use strict';
const $=id=>document.getElementById(id);let current=null,selected=new Set();
const status=s=>$('status').textContent=s;
async function api(path,data){const r=await fetch('/api/bots/'+path,{credentials:'same-origin',cache:'no-store',...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});const j=await r.json();if(!r.ok)throw Error(j.error||'Permintaan gagal');return j;}
const button=(text,action)=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=()=>run(action,b);return b;};
async function run(fn,b){if(b)b.disabled=true;try{await fn();status('Siap.');}catch(e){status(e.message)}finally{if(b)b.disabled=false}}
function showToken(t){$('secret').value=t;$('secretBox').hidden=false;}
$('hide').onclick=()=>{$('secret').value='';$('secretBox').hidden=true;};
async function list(){const d=await api('list');$('list').replaceChildren(...d.bots.map(b=>button(b.display_name+' @'+b.username,()=>open(b))));return d.bots;}
async function open(b){current=b;selected=new Set();$('detail').hidden=false;$('name').textContent=b.display_name;for(const k of ['enabled','offline','online','daily'])$('settings').elements[k].checked=!!b[k];$('search').reset();$('log').textContent='';await people('',true);}
async function people(q,initial=false){const id=current.id;const d=await api('recipients?id='+encodeURIComponent(id)+'&q='+encodeURIComponent(q));if(current.id!==id)return;if(initial)selected=new Set(d.users.filter(u=>u.selected).map(u=>u.id));$('people').replaceChildren(...d.users.map(u=>{const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.checked=selected.has(u.id);c.onchange=()=>{if(c.checked){if(selected.size>=10){c.checked=false;status('Maksimal 10 penerima');return;}selected.add(u.id)}else selected.delete(u.id);};l.append(c,document.createTextNode(' '+u.display_name+' (@'+u.username+')'));return l;}));}
$('create').onsubmit=e=>{e.preventDefault();run(async()=>{const d=await api('create',Object.fromEntries(new FormData(e.target)));showToken(d.token);const bots=await list();await open(bots.find(b=>b.id===d.id));await subs();},e.submitter);};
$('search').onsubmit=e=>{e.preventDefault();run(()=>people(e.target.elements.q.value),e.submitter);};
$('save').onclick=()=>run(()=>api('recipients',{id:current.id,users:[...selected]}),$('save'));
$('settings').onsubmit=e=>{e.preventDefault();run(()=>api('settings',{id:current.id,...Object.fromEntries(['enabled','offline','online','daily'].map(k=>[k,e.target.elements[k].checked]))}),e.submitter);};
$('rotate').onclick=()=>{if(confirm('Cabut token lama dan buat token baru?'))run(async()=>showToken((await api('rotate',{id:current.id})).token),$('rotate'));};
$('history').onclick=()=>run(async()=>{$('log').textContent=(await api('history?id='+encodeURIComponent(current.id))).events.map(e=>e.created_at+' UTC | '+e.kind+' | '+e.event_key).join('\n')||'Belum ada event';},$('history'));
async function subs(){const d=await api('subscriptions');$('subs').replaceChildren(...d.bots.map(b=>button(b.display_name+' — '+(b.blocked?'Izinkan lagi':'Blokir'),async()=>{await api('block',{id:b.id,blocked:!b.blocked});await subs();})));}
run(async()=>{const r=await fetch('/api/auth/me',{cache:'no-store'});if(!r.ok)throw Error('Silakan login melalui halaman TemanChat.');const d=await r.json();$('prefs').hidden=false;await subs();if(d.user.is_admin){$('admin').hidden=false;await list();}});
