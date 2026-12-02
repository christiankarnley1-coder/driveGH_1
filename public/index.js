const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>'GHS '+Number(v).toLocaleString('en-GH');
let tok=localStorage.getItem('btok'),me=null,favs=[],cat='',cars=[],showFav=false,after=null,photo=null,t0;
const ph='<svg viewBox="0 0 220 100" width="150"><path d="M20 70 L28 50 Q34 38 50 36 L90 34 Q104 18 124 18 L150 20 Q168 24 178 44 L196 50 Q206 54 206 66 L206 72 L20 72Z" fill="#8a9a90"/><circle cx="62" cy="74" r="14" fill="#222"/><circle cx="164" cy="74" r="14" fill="#222"/></svg>';
const toast=m=>{const t=$('toast');t.textContent=m;t.classList.add('on');clearTimeout(t0);t0=setTimeout(()=>t.classList.remove('on'),3500)};
const close=()=>$('modal').classList.remove('on'),show=h=>{$('modal').innerHTML='<div class="mbox">'+h+'</div>';$('modal').classList.add('on')};
async function api(u,o={}){const r=await fetch(u,{...o,headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:o.body&&JSON.stringify(o.body)});
  const j=await r.json().catch(()=>({}));if(!r.ok){if(j.login){logout(true)}throw new Error(j.error||'Something went wrong')}return j}
const av=(u,lg)=>u.avatar?`<img class="av${lg?' lg':''}" src="${esc(u.avatar)}" alt="">`:`<span class="av${lg?' lg':''}">${esc((u.name||'?')[0].toUpperCase())}</span>`;
function nav(){$('acct').innerHTML=me?`<a class="lnk" href="#" data-prof="1">${av(me)}${esc(me.name.split(' ')[0])}</a>`:'<a class="btn ghost sm" href="#" data-auth="1">Log in / Sign up</a>';$('favN').textContent=favs.length}
// ----- accounts -----
function authBox(msg,mode='login'){
  const reg=mode==='reg';
  show(`<h2 style="margin:0 0 4px">${reg?'Create a buyer account':'Buyer login'}</h2><p class="mute">${esc(msg||'Log in to save cars and message sellers.')}</p>
  <form class="f" id="af">${reg?'<input id="a_n" required placeholder="Your full name"><input id="a_p" required type="tel" placeholder="Phone number">':''}
  <input id="a_e" type="email" required placeholder="Email"><input id="a_w" type="password" required placeholder="Password (6+ characters)"><div class="err" id="aerr"></div>
  <button class="btn">${reg?'Create account':'Log in'}</button></form>
  <p class="mute" style="text-align:center"><a href="#" data-mode="${reg?'login':'reg'}" style="text-decoration:underline">${reg?'I already have an account':'New here? Create a free account'}</a>  -  <a href="#" data-x="1" style="text-decoration:underline">Cancel</a></p>
  <p class="mute">Want to sell cars? <a href="/seller.html" style="text-decoration:underline">Go to the seller portal</a></p>`);
  $('af').onsubmit=async e=>{e.preventDefault();try{
    const j=await api('/api/buyer/'+(reg?'register':'login'),{method:'POST',body:{email:$('a_e').value,password:$('a_w').value,name:reg?$('a_n').value:'',phone:reg?$('a_p').value:''}});
    tok=j.token;localStorage.setItem('btok',tok);me=j.user;favs=j.user.favs||[];nav();draw();close();toast('Welcome, '+me.name.split(' ')[0]+'!');if(after){const f=after;after=null;f()}}catch(x){$('aerr').textContent=x.message}};
}
function need(msg,fn){after=fn||null;authBox(msg)}
function logout(silent){tok=null;me=null;favs=[];localStorage.removeItem('btok');showFav=false;nav();draw();if(!silent){close();toast('Logged out')}}
async function profile(){
  const my=await api('/api/buyer/inquiries').catch(()=>[]);photo=null;
  show(`<h2 style="margin:0 0 10px">My profile</h2><form class="f" id="pf"><div style="display:flex;gap:14px;align-items:center"><span id="pav">${av(me,1)}</span>
  <div><button type="button" class="btn ghost sm" id="chg">Change photo</button><input type="file" id="pfile" accept="image/*" hidden></div></div>
  <input id="p_n" required value="${esc(me.name)}" placeholder="Full name"><input id="p_p" type="tel" value="${esc(me.phone)}" placeholder="Phone">
  <textarea id="p_b" rows="3" maxlength="300" placeholder="Short bio: what kind of car are you looking for?">${esc(me.bio)}</textarea><div class="err" id="perr"></div>
  <button class="btn dark">Save profile</button></form>
  <h3 style="margin:18px 0 4px">My messages (${my.length})</h3>${my.length?my.map(i=>`<div class="msg"><b>${esc(i.carName)}</b><div class="mute">${esc(i.message)}</div></div>`).join(''):'<p class="mute">You have not messaged any sellers yet.</p>'}
  <div style="display:flex;gap:10px;margin-top:14px"><button class="btn ghost" data-x="1" style="flex:1">Close</button><button class="btn ghost" data-out="1" style="flex:1">Log out</button></div>`);
  $('chg').onclick=()=>$('pfile').click();
  $('pfile').onchange=function(){const f=this.files[0];if(!f)return;const r=new FileReader();r.onload=()=>{const im=new Image();im.onload=()=>{const s=Math.min(1,400/im.width),c=document.createElement('canvas');c.width=im.width*s;c.height=im.height*s;c.getContext('2d').drawImage(im,0,0,c.width,c.height);
    photo=c.toDataURL('image/jpeg',.85);$('pav').innerHTML=`<img class="av lg" src="${photo}" alt="">`};im.src=r.result};r.readAsDataURL(f)};
  $('pf').onsubmit=async e=>{e.preventDefault();try{me={...me,...await api('/api/buyer/me',{method:'PATCH',body:{name:$('p_n').value,phone:$('p_p').value,bio:$('p_b').value,avatar:photo}})};nav();close();toast('Profile saved')}catch(x){$('perr').textContent=x.message}};
}
// ----- cars -----
$('chips').innerHTML=[['','All'],['Sedan','Sedans'],['SUV','SUVs'],['Pickup','Pickups'],['Bus','Buses']].map(([v,l],i)=>`<button class="chip${i?'':' on'}" data-t="${v}">${l}</button>`).join('');
async function load(){const p=new URLSearchParams({q:$('q').value,loc:$('loc').value,max:$('max').value,cond:$('cond').value,type:cat,sort:$('sort').value});cars=await (await fetch('/api/cars?'+p)).json();draw()}
function draw(){
  const list=showFav?cars.filter(c=>favs.includes(c.id)):cars;$('favN').textContent=favs.length;$('count').textContent=list.length+' car'+(list.length==1?'':'s');
  $('grid').innerHTML=list.length?list.map(c=>`<article class="car" data-id="${c.id}"><div class="pic">${c.images[0]?`<img src="${esc(c.images[0])}" alt="">`:ph}</div>
    <span class="tag${c.status=='sold'?' sold':''}">${c.status=='sold'?'Sold':esc(c.cond)}</span><button class="fav" data-f="${c.id}" aria-label="Save">${favs.includes(c.id)?'Saved':'Save'}</button>
    <div class="cb"><h3>${esc(c.name)} ${c.year}</h3><div class="meta"><span>${Number(c.km).toLocaleString('en-GH')} km</span><span>${esc(c.trans)}</span><span>${esc(c.type)}</span></div>
    <div class="price">${money(c.price)}</div><div class="mute">Location:  ${esc(c.loc)}  -  ${esc(c.seller.name)}</div></div></article>`).join(''):`<div class="empty">${showFav?'No saved cars yet. Tap Save on a car to add it here.':'No cars match. Try widening your filters.'}</div>`;
}
async function toggleFav(id){
  if(!me)return need('Log in to save cars to your account.',()=>toggleFav(id));
  try{favs=await api('/api/buyer/favs/'+id,{method:favs.includes(id)?'DELETE':'PUT'});draw()}catch(x){toast(x.message)}
}
async function openCar(id){
  const c=await (await fetch('/api/cars/'+id)).json(),wa=String(c.seller.phone).replace(/\D/g,'').replace(/^0/,'233');
  const act=c.status=='sold'?'<p class="err">This car has been sold.</p>':me?`<a class="btn dark" style="display:block" target="_blank" rel="noopener" href="https://wa.me/${wa}?text=${encodeURIComponent('Hi, is the '+c.name+' '+c.year+' still available?')}">WhatsApp seller</a>
    <form class="f" id="inq"><b>Message the seller</b><p class="mute" style="margin:0">Sending as ${esc(me.name)}  -  ${esc(me.phone)}</p><textarea id="imsg" required rows="3" placeholder="I would like to inspect this car..."></textarea><div class="err" id="ierr"></div><button class="btn">Send message</button></form>`
    :`<div class="lock"><b>Log in to contact this seller</b><p class="mute" style="margin:4px 0 10px">Messaging and WhatsApp are for logged-in buyers. It takes a minute and it is free.</p><button class="btn dark" data-login="${id}">Log in / Sign up</button></div>`;
  show(`<div class="gal">${c.images.length?c.images.map(s=>`<img src="${esc(s)}" alt="">`).join(''):'<div class="ph">No photos yet</div>'}</div>
  <h2 style="margin:0">${esc(c.name)} ${c.year}</h2><div class="price">${money(c.price)}</div>
  <div class="meta" style="margin-top:8px"><span>${Number(c.km).toLocaleString('en-GH')} km</span><span>${esc(c.trans)}</span><span>${esc(c.type)}</span><span>${esc(c.cond)}</span><span>${esc(c.loc)}</span></div>
  <p>${esc(c.desc)||'No description.'}</p><p class="mute">Seller: <b>${esc(c.seller.name)}</b></p>${act}
  <button class="btn ghost" style="margin-top:10px;width:100%" data-x="1">Close</button>`);
  const f=$('inq');if(f)f.onsubmit=async e=>{e.preventDefault();try{await api('/api/cars/'+id+'/inquiries',{method:'POST',body:{message:$('imsg').value}});close();toast('Message sent. The seller will contact you.')}catch(x){$('ierr').textContent=x.message}};
}
document.addEventListener('click',e=>{const t=e.target,d=t.dataset;
  if(d.t!==undefined){cat=d.t;document.querySelectorAll('.chip').forEach(x=>x.classList.toggle('on',x===t));load()}
  else if(d.f){e.stopPropagation();toggleFav(+d.f)}
  else if(d.x||t===$('modal')){e.preventDefault();close()}
  else if(d.login){need('Log in to message this seller.',()=>openCar(d.login))}
  else if(d.mode){e.preventDefault();authBox('',d.mode)}
  else if(d.out)logout();
  else if(d.auth){e.preventDefault();need()}
  else if(d.prof){e.preventDefault();profile()}
  else if(t.closest('#favBtn')){e.preventDefault();if(!me)return need('Log in to see your saved cars.',()=>{showFav=true;draw()});showFav=!showFav;toast(showFav?'Showing saved cars':'Showing all cars');draw()}
  else if(t.closest('.car'))openCar(t.closest('.car').dataset.id);
});
['q','loc','max','cond','sort'].forEach(i=>$(i).addEventListener('input',()=>{clearTimeout(window.d);window.d=setTimeout(load,250)}));
new EventSource('/api/events').onmessage=e=>{const d=JSON.parse(e.data);if(d.type==='cars'){load();if(d.title)toast('New listing: '+d.title)}};
(async()=>{if(tok){try{me=await api('/api/buyer/me');favs=me.favs||[]}catch{tok=null;localStorage.removeItem('btok')}}nav();load()})();
