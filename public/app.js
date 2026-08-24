const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let callsCache = [];

async function json(url, options) {
  const r = await fetch(url, options);
  if (!r.ok) throw new Error(await r.text());
  return r.status === 204 ? null : r.json();
}

async function loadContacts() {
  const contacts = await json('/api/contacts');
  document.querySelector('#contacts').innerHTML = contacts.length ? `<table><tr><th>Name</th><th>Phone</th><th>Delay</th><th></th></tr>${contacts.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td>${esc(c.greetingDelaySeconds ?? 7)}s</td><td><button onclick="removeContact('${encodeURIComponent(c.phone)}')">Delete</button></td></tr>`).join('')}</table>` : '<p class="muted">No callers saved.</p>';
}

async function removeContact(phone) {
  await json('/api/contacts/' + phone, { method: 'DELETE' });
  loadContacts();
}

contactForm.addEventListener('submit', async e => {
  e.preventDefault();
  await json('/api/contacts', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ phone: phone.value, name: name.value, greetingDelaySeconds: delay.value, customGreeting: greeting.value })
  });
  contactForm.reset(); delay.value = 7; loadContacts();
});

async function loadCalls() {
  callsCache = await json('/api/calls');
  calls.innerHTML = callsCache.length ? `<table><tr><th>Started</th><th>Caller</th><th>Duration</th><th>Status</th></tr>${callsCache.map((c,i) => `<tr class="call" onclick="showCall(${i})"><td>${new Date(c.startedAt).toLocaleString()}</td><td>${esc(c.callerName || c.from || 'Unknown')}</td><td>${c.durationSeconds ? Math.floor(c.durationSeconds/60)+':' + String(c.durationSeconds%60).padStart(2,'0') : '—'}</td><td><span class="pill">${esc(c.status)}</span></td></tr>`).join('')}</table>` : '<p class="muted">No calls yet.</p>';
}

function showCall(i) {
  const c = callsCache[i];
  callDetail.innerHTML = `<h2>${esc(c.callerName || c.from || 'Unknown caller')}</h2>
  <p>${new Date(c.startedAt).toLocaleString()} · ${esc(c.callSid)}</p>
  <h3>Summary</h3><pre>${esc(c.summary || 'Not available yet.')}</pre>
  <h3>Transcript</h3><pre>${esc(c.transcriptText || 'Not available yet.')}</pre>
  <h3>Recording</h3>${c.recordingPath ? `<audio controls preload="none" src="/api/calls/${encodeURIComponent(c.callSid)}/audio"></audio>` : `<p>${c.recordingUrl ? 'Recording captured; local processing is not finished yet.' : 'No recording URL yet.'}</p>`}
  ${c.error ? `<h3>Error</h3><pre>${esc(c.error)}</pre>` : ''}`;
  callDialog.showModal();
}

loadContacts(); loadCalls(); setInterval(loadCalls, 10000);
