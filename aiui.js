/* AI Connections: settings dialog (Moderation menu) + helpers for chatting with AI assistants */
(function () {
  const pend = {};
  window.botsInfo = window.botsInfo || {};
  window.aiResult = d => { const q = pend[d.op]; if (q && q.length) q.shift()(d); };
  window.aiBots = list => { window.botsInfo = {}; for (const b of list || []) { window.botsInfo[b.n.toLowerCase()] = b; if (b.av) avMap[b.n.toLowerCase()] = b.av; } };
  window.isBotName = n => !!window.botsInfo[String(n || '').toLowerCase()] || !!(users || []).find(u => u.bot && u.n.toLowerCase() === String(n || '').toLowerCase());
  const call = msg => new Promise(res => {
    (pend[msg.op] = pend[msg.op] || []).push(res);
    wsSend(Object.assign({ t: 'ai' }, msg));
    setTimeout(() => { const q = pend[msg.op]; const i = q ? q.indexOf(res) : -1; if (i >= 0) { q.splice(i, 1); res({ ok: false, error: 'No answer from the server.' }); } }, 130000);
  });
  const row = (label, el, hint) => h('div', { class: 'airow' }, h('label', { text: label }), el, hint ? h('div', { class: 'small', text: hint }) : null);
  const chk = (label, on) => { const c = h('input', { type: 'checkbox' }); c.checked = !!on; return { c, el: h('label', { class: 'prow' }, c, h('span', { text: label })) }; };

  window.aiDialog = async function () {
    const body = h('div', { class: 'aibox' }), msg = h('div', { class: 'acctmsg' });
    let dlg = null;
    async function draw(data) {
      body.innerHTML = '';
      if (!data) { data = await call({ op: 'list' }); if (!data.ok) { body.append(h('div', { class: 'acctmsg bad', text: data.error })); return; } }
      const master = chk('Turn AI connections on for this chat', data.enabled);
      master.c.addEventListener('change', async () => { const r = await call({ op: 'master', on: master.c.checked }); if (r.ok) draw(r); else { msg.textContent = r.error; msg.className = 'acctmsg bad'; master.c.checked = !master.c.checked; } });
      body.append(h('div', { class: 'small', text: 'Connect any OpenAI-compatible AI (LM Studio, Ollama, ChatGPT, Gemini…). It is OFF until you turn it on. Your API key stays on the server.' }), master.el);
      if (!data.bots.length) body.append(h('div', { class: 'small', style: 'margin:10px 0', text: 'No AI connections yet.' }));
      for (const b of data.bots) {
        body.append(h('div', { class: 'airow bot' },
          b.avatar ? h('img', { src: b.avatar, class: 'aiav' }) : h('span', { class: 'aiav', text: '🤖' }),
          h('div', { style: 'flex:1;min-width:0' }, h('b', { text: b.name }), h('span', { class: 'small', text: '  ' + (b.enabled ? '' : '(paused) ') + (b.mode === 'private' ? 'private' : 'public') + ' • ' + b.rooms.join(', ') + (b.ownerName ? ' • by ' + b.ownerName : '') })),
          h('button', { text: 'Edit', onclick: () => edit(b) })));
      }
      body.append(h('div', { style: 'margin-top:8px' }, h('button', { class: 'pri', text: '+ Add an AI', onclick: () => edit(null) })), msg);
    }
    function edit(b) {
      b = b || { name: '', bio: '', prompt: '', baseUrl: 'http://localhost:1234/v1', model: '', rooms: ['Lobby'], mode: 'public', dm: true, replyAll: false, vision: true, ctx: 8, maxTokens: 1024, temp: 0.7, cooldown: 3, enabled: true, avatar: '' };
      const f = {
        name: h('input', { maxLength: 20, value: b.name, placeholder: 'e.g. LunaBot' }),
        bio: h('input', { maxLength: 200, value: b.bio, placeholder: 'Shown on its profile' }),
        prompt: h('textarea', { rows: 5, maxLength: 4000, placeholder: 'Custom prompt: personality, rules, what it should know…' }),
        baseUrl: h('input', { value: b.baseUrl, placeholder: 'http://localhost:1234/v1' }),
        key: h('input', { type: 'password', autocomplete: 'off', placeholder: b.hasKey ? 'Saved (leave blank to keep)' : 'Optional for local AIs' }),
        model: h('input', { value: b.model, placeholder: 'model name' }),
        models: h('datalist', { id: 'aimodels' }),
        mode: h('select', {}, h('option', { value: 'public', text: 'Public – everyone in the room sees its answers' }), h('option', { value: 'private', text: 'Private – only the person who asked sees the answer' })),
        trig: h('select', {}, h('option', { value: '0', text: 'Only when someone @mentions it or replies to it' }), h('option', { value: '1', text: 'Every message in its rooms' })),
        ctx: h('input', { type: 'number', min: 0, max: 30, value: b.ctx }), maxTokens: h('input', { type: 'number', min: 16, max: 8192, value: b.maxTokens }),
        temp: h('input', { type: 'number', min: 0, max: 2, step: 0.1, value: b.temp }), cooldown: h('input', { type: 'number', min: 0, max: 120, value: b.cooldown }),
        extra: h('input', { value: '', placeholder: 'other room names, comma separated' }),
      };
      f.model.setAttribute('list', 'aimodels'); f.prompt.value = b.prompt || ''; f.mode.value = b.mode; f.trig.value = b.replyAll ? '1' : '0';
      let avatar = b.avatar ? b.avatar.replace('/m/', '') : '';
      const avImg = h('img', { class: 'aiav', src: b.avatar || '', style: b.avatar ? '' : 'display:none' }), avMsg = h('span', { class: 'small' });
      const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
      file.addEventListener('change', async () => {
        const fl = file.files[0]; if (!fl) return; avMsg.textContent = 'Uploading…';
        const r = await uploadMedia(fl, fl.name, 'botavatar');
        if (r && r.ok) { avatar = r.id; avImg.src = r.url; avImg.style.display = ''; avMsg.textContent = ''; } else avMsg.textContent = (r && r.error) || 'Upload failed (picture upload needs an account).';
      });
      const known = new Set(); (roomsData || []).forEach(c => c.rooms.forEach(r => known.add(r.name)));
      const sel = new Set(b.rooms || ['Lobby']); const all = chk('All rooms', sel.has('*'));
      const boxes = [...known].map(n => { const k = chk(n, sel.has(n)); k.n = n; return k; });
      const extraNames = [...sel].filter(n => n !== '*' && !known.has(n)); f.extra.value = extraNames.join(', ');
      const dm = chk('Allow direct messages (people can IM it)', b.dm), vis = chk('Allow pictures and files (it can look at images and read text files)', b.vision), on = chk('Enabled', b.enabled);
      const emsg = h('div', { class: 'acctmsg' });
      const gather = () => {
        const rooms = all.c.checked ? ['*'] : boxes.filter(k => k.c.checked).map(k => k.n).concat(f.extra.value.split(',').map(s => s.trim()).filter(Boolean));
        return { id: b.id, name: f.name.value.trim(), bio: f.bio.value, prompt: f.prompt.value, baseUrl: f.baseUrl.value, apiKey: f.key.value, model: f.model.value, avatar,
          rooms, mode: f.mode.value, replyAll: f.trig.value === '1', dm: dm.c.checked, vision: vis.c.checked, enabled: on.c.checked,
          ctx: +f.ctx.value, maxTokens: +f.maxTokens.value, temp: +f.temp.value, cooldown: +f.cooldown.value };
      };
      const loadModels = h('button', { text: 'Load models', onclick: async () => {
        emsg.textContent = 'Asking the AI server…'; emsg.className = 'acctmsg';
        const r = await call({ op: 'models', bot: gather() });
        if (!r.ok) { emsg.textContent = r.error; emsg.className = 'acctmsg bad'; return; }
        f.models.innerHTML = ''; r.models.forEach(m => f.models.append(h('option', { value: m })));
        if (!f.model.value && r.models[0]) f.model.value = r.models[0];
        emsg.textContent = 'Found ' + r.models.length + ' model(s). Pick one in the Model box.'; emsg.className = 'acctmsg good';
      } });
      const test = h('button', { text: 'Test connection', onclick: async () => {
        emsg.textContent = 'Testing…'; emsg.className = 'acctmsg';
        const r = await call({ op: 'test', bot: gather() });
        emsg.textContent = r.ok ? 'Connected! The AI answered: “' + r.answer + '”' : r.error; emsg.className = 'acctmsg ' + (r.ok ? 'good' : 'bad');
      } });
      const form = h('div', { class: 'aibox' },
        row('Name', f.name, 'This is how it appears in the room and member list (3-20 letters/numbers).'),
        row('Picture', h('div', { style: 'display:flex;gap:8px;align-items:center' }, avImg, h('button', { text: 'Choose picture…', onclick: () => file.click() }), h('button', { text: 'Remove', onclick: () => { avatar = ''; avImg.style.display = 'none'; } }), avMsg, file)),
        row('Description', f.bio), row('Custom prompt', f.prompt),
        row('Base URL', f.baseUrl, 'LM Studio: http://localhost:1234/v1 • OpenAI: https://api.openai.com/v1 • Gemini: https://generativelanguage.googleapis.com/v1beta/openai'),
        row('API key', f.key), row('Model', h('div', { style: 'display:flex;gap:6px' }, f.model, f.models, loadModels)),
        h('div', { class: 'airow' }, h('label', { text: 'Rooms' }), all.el, h('div', { class: 'airooms' }, boxes.map(k => k.el)), f.extra),
        row('Who sees answers', f.mode), row('Answers when', f.trig), dm.el, vis.el,
        h('div', { class: 'airow ai4' }, row('Messages it reads', f.ctx), row('Max reply tokens', f.maxTokens), row('Creativity (0-2)', f.temp), row('Seconds between asks', f.cooldown)),
        on.el, test, emsg);
      const d2 = dialog(b.id ? 'Edit ' + b.name : 'Add an AI', [form], [
        { label: 'Save', primary: true, fn: async () => {
          emsg.textContent = 'Saving…'; emsg.className = 'acctmsg';
          const r = await call({ op: 'save', bot: gather() });
          if (!r.ok) { emsg.textContent = r.error; emsg.className = 'acctmsg bad'; return false; }
          draw(r);
        } },
        ...(b.id ? [{ label: 'Delete', fn: async () => { if (!confirm('Delete ' + b.name + '?')) return false; const r = await call({ op: 'delete', id: b.id }); if (!r.ok) { emsg.textContent = r.error; emsg.className = 'acctmsg bad'; return false; } draw(r); } }] : []),
        { label: 'Cancel' }]);
      d2.el.classList.add('wide');
    }
    dlg = dialog('AI Connections', [body], [{ label: 'Close', primary: true }]);
    dlg.el.classList.add('wide');
    draw();
  };

  window.aiAssistantsDialog = function () {
    const list = Object.values(window.botsInfo).filter(b => b.dm);
    const body = list.length ? list.map(b => h('div', { class: 'airow bot' }, b.av ? h('img', { src: b.av, class: 'aiav' }) : h('span', { class: 'aiav', text: '🤖' }),
      h('div', { style: 'flex:1' }, h('b', { text: b.n }), h('div', { class: 'small', text: b.bio || 'AI assistant' })), h('button', { text: 'Message', onclick: () => openIM(b.n) })))
      : [h('div', { text: 'No AI assistants are available right now.' })];
    dialog('AI Assistants', body, [{ label: 'Close', primary: true }]);
  };
})();
