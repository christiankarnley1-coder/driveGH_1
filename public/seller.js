
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>'GHS '+Number(v).toLocaleString('en-GH'),ago=t=>{const m=Math.round((Date.now()-t)/6e4);return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'};
let tok=localStorage.getItem('tok'),me=null,mode='login',photos=[],cars=[],inqs=[],es,t0;
let processingPhotos=false,publishing=false;
const MAX_FILE_SIZE=10*1024*1024;
const MAX_TOTAL_IMAGE_SIZE=15*1024*1024;const toast=m=>{const t=$('toast');t.textContent=m;t.classList.add('on');clearTimeout(t0);t0=setTimeout(()=>t.classList.remove('on'),3500)};
async function api(u,o={}){const r=await fetch(u,{...o,headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:o.body&&JSON.stringify(o.body)});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Something went wrong');return j}
function setMode(m){mode=m;$('regF').hidden=m=='login';$('aBtn').textContent=m=='login'?'Log in':'Create seller account';$('tLogin').className='btn '+(m=='login'?'dark':'ghost');$('tReg').className='btn '+(m=='login'?'ghost':'dark');$('aerr').textContent=''}
$('tLogin').onclick=()=>setMode('login');$('tReg').onclick=()=>setMode('reg');
$('af').onsubmit=async e=>{e.preventDefault();try{
  const j=await api('/api/seller/'+(mode=='login'?'login':'register'),{method:'POST',body:{email:$('a_e').value,password:$('a_w').value,name:$('a_n').value,business:$('a_b').value,phone:$('a_p').value}});
  tok=j.token;me=j.user;localStorage.setItem('tok',tok);enter()}catch(x){$('aerr').textContent=x.message}};
$('out').onclick=()=>{localStorage.removeItem('tok');tok=null;me=null;if(es)es.close();$('auth').hidden=false;$('dash').hidden=true;$('out').hidden=true;$('who').textContent=''};
async function boot(){if(!tok)return;try{me=await api('/api/seller/me');enter()}catch{$('out').onclick()}}
function enter(){$('auth').hidden=true;$('dash').hidden=false;$('out').hidden=false;$('who').textContent=me.business||me.name;refresh();
  if(es)es.close();es=new EventSource('/api/events');es.onmessage=e=>{const d=JSON.parse(e.data);
    if(d.type==='inquiry'&&d.sellerId===me.id){refresh();toast('New message from a buyer!');$('newInq').hidden=false}else if(d.type==='cars')refresh()}}
async function refresh(){[cars,inqs]=await Promise.all([api('/api/seller/cars'),api('/api/seller/inquiries')]);draw()}
function draw(){
  $('stats').innerHTML=[['Listings',cars.length],['Available',cars.filter(c=>c.status=='available').length],['Views',cars.reduce((a,c)=>a+c.views,0)],['Messages',inqs.length]].map(([l,v])=>`<div class="stat"><b>${v}</b>${l}</div>`).join('');
  $('inq').innerHTML=inqs.length?inqs.map(i=>`<div class="row">${i.avatar?`<img src="${esc(i.avatar)}" alt="" style="border-radius:50%;width:48px;height:48px">`:''}<div class="g"><b>${esc(i.name)}</b> \u00B7 <a href="tel:${esc(i.phone)}">${esc(i.phone)}</a><div class="mute">${esc(i.carName)} \u00B7 ${ago(i.createdAt)}</div>${i.bio?`<div class="mute">About the buyer: ${esc(i.bio)}</div>`:''}<div>${esc(i.message)||'<i class="mute">No message</i>'}</div></div></div>`).join(''):'<p class="mute">No messages yet. Logged-in buyers\u2019 messages appear here live.</p>';
  $('mine').innerHTML=cars.length?cars.map(c=>`<div class="row">${c.images[0]?`<img src="${esc(c.images[0])}" alt="">`:'<div class="th"></div>'}<div class="g"><b>${esc(c.name)} ${c.year}</b><div class="mute">${money(c.price)} \u00B7 ${c.views} views \u00B7 ${c.status}</div></div>
    <button class="btn ghost sm" data-s="${c.id}" data-v="${c.status=='sold'?'available':'sold'}">${c.status=='sold'?'Relist':'Mark sold'}</button><button class="btn ghost sm" data-d="${c.id}">Delete</button></div>`).join(''):'<p class="mute">You haven\u2019t posted a car yet.</p>';
}
document.addEventListener('click',async e=>{const t=e.target;try{
  if(t.dataset.s){await api('/api/seller/cars/'+t.dataset.s,{method:'PATCH',body:{status:t.dataset.v}})}
  if(t.dataset.d&&confirm('Delete this listing?')){await api('/api/seller/cars/'+t.dataset.d,{method:'DELETE'})}
  if(t.dataset.rm){photos.splice(+t.dataset.rm,1);thumbs()}}catch(x){toast(x.message)}});
function thumbs(){$('thumbs').innerHTML=photos.map((s,i)=>`<span><img src="${s}" alt=""><button type="button" data-rm="${i}">\u00D7</button></span>`).join('')}
async function addFiles(fl){
  if(processingPhotos){
    toast('Please wait for the current images to finish processing.');
    return;
  }

  const files=[...fl];

  if(!files.length)return;

  if(photos.length>=6){
    toast('Maximum of 6 photos allowed.');
    return;
  }

  const remaining=6-photos.length;
  const selected=files.slice(0,remaining);

  if(files.length>remaining){
    toast(`Only ${remaining} additional photo(s) can be added.`);
  }

  processingPhotos=true;
  const publishButton=$('pf').querySelector('button[type="submit"],button:not([type])');
  publishButton.disabled=true;

  try{
    for(const file of selected){
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)){
        toast(`${file.name}: Only JPEG, PNG and WebP are allowed.`);
        continue;
      }

      if(file.size>MAX_FILE_SIZE){
        toast(`${file.name}: File exceeds the 10 MB limit.`);
        continue;
      }

      const dataUrl=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(new Error('Could not read '+file.name));
        reader.readAsDataURL(file);
      });

      const image=await new Promise((resolve,reject)=>{
        const img=new Image();
        img.onload=()=>resolve(img);
        img.onerror=()=>reject(new Error('Could not decode '+file.name));
        img.src=dataUrl;
      });

      const scale=Math.min(1,1000/Math.max(image.width,image.height));
      const canvas=document.createElement('canvas');

      canvas.width=Math.max(1,Math.round(image.width*scale));
      canvas.height=Math.max(1,Math.round(image.height*scale));

      const context=canvas.getContext('2d');

      if(!context)throw new Error('Image processing is unavailable.');

      context.drawImage(image,0,0,canvas.width,canvas.height);

      const compressed=canvas.toDataURL('image/jpeg',0.8);
      const estimatedBytes=Math.ceil((compressed.length-compressed.indexOf(',')-1)*0.75);

      const currentBytes=photos.reduce(
        (total,photo)=>total+Math.ceil((photo.length-photo.indexOf(',')-1)*0.75),
        0
      );

      if(currentBytes+estimatedBytes>MAX_TOTAL_IMAGE_SIZE){
        toast('Combined image size cannot exceed 20 MB.');
        continue;
      }

      photos.push(compressed);
      thumbs();
    }
  }catch(error){
    toast(error.message||'Image processing failed.');
  }finally{
    processingPhotos=false;
    publishButton.disabled=false;
  }
}
$('drop').onclick=()=>$('files').click();$('files').onchange=function(){addFiles(this.files);this.value=''};
$('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('over')};$('drop').ondragleave=()=>$('drop').classList.remove('over');
$('drop').ondrop=e=>{e.preventDefault();$('drop').classList.remove('over');addFiles(e.dataTransfer.files)};
$('pf').onsubmit=async e=>{
  e.preventDefault();

  if(processingPhotos){
    $('perr').textContent='Please wait for image processing to finish.';
    return;
  }

  if(publishing)return;

  $('perr').textContent='';
  publishing=true;

  const button=$('pf').querySelector('button[type="submit"],button:not([type])');
  button.disabled=true;
  button.textContent='Publishing...';

  try{
    await api('/api/cars',{
      method:'POST',
      body:{
        name:$('p_n').value,
        year:$('p_y').value,
        price:$('p_p').value,
        km:$('p_k').value,
        loc:$('p_l').value,
        cond:$('p_c').value,
        type:$('p_t').value,
        trans:$('p_r').value,
        desc:$('p_d').value,
        images:photos
      }
    });

    $('pf').reset();
    photos=[];
    thumbs();
    toast('Published! Buyers can see it now.');
    await refresh();

  }catch(x){
    $('perr').textContent=x.message;

  }finally{
    publishing=false;
    button.disabled=false;
    button.textContent='Publish to buyers';
  }
};
boot();
