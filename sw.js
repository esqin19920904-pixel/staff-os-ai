const C='staffos-v6',F=['./','./index.html','./manifest.json'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(F)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;e.respondWith(fetch(e.request.url,{cache:'no-cache'}).then(r=>{if(r.ok&&!new URL(e.request.url).search){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('./index.html'))))});
self.addEventListener('push',e=>{e.waitUntil((async()=>{
 let items=[];
 try{
  const db=await new Promise((res,rej)=>{const q=indexedDB.open('staffos');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
  const s=await new Promise((res,rej)=>{const q=db.transaction('kv').objectStore('kv').get('s');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
  const c=s&&s.sync;
  if(c&&c.url&&c.token){const r=await fetch(c.url.replace(/\/+$/,'')+'/api/push/pending',{headers:{Authorization:'Bearer '+c.token}});if(r.ok)items=(await r.json()).items||[]}
 }catch(_){}
 if(!items.length)items=[{id:'g',title:'STAFF OS AI',body:'Fasilə və ya icazə vaxtı bitən işçi ola bilər. Proqramı aç.'}];
 for(const i of items)await self.registration.showNotification(i.title,{body:i.body,tag:i.id,renotify:true,requireInteraction:true,vibrate:[300,100,300,100,300]});
})())});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{for(const c of l){if('focus'in c)return c.focus()}return self.clients.openWindow('./')}))});
