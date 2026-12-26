export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (err) {
      console.error('rhythm-space worker error', err);
      return json({ error: err?.message || 'Internal server error' }, 500);
    }
  }
};

async function handleRequest(request, env) {
  const MAX_SHEETS_PER_ACCOUNT = 25;
  const MAX_SHEET_BYTES = 2 * 1024 * 1024;
  const url = new URL(request.url);

  if (url.pathname === '/api/ai/second-chair' && request.method === 'POST') {
    return handleSecondChairAI(request, env);
  }

  if (!url.pathname.startsWith('/api/sheets')) {
    return env.ASSETS.fetch(request);
  }

  const userId = request.headers.get('X-Rym-User-Id');
  if (!userId) {
    return json({ error: 'Missing user id' }, 401);
  }

  if (!env.DB) {
    return json({ error: 'Sheet storage is not configured' }, 503);
  }

  await ensureSchema(env.DB);

  const omrUrl = (env.OMR_SPACE_URL || '').replace(/\/$/, '');

  if (url.pathname === '/api/sheets/omr/predict' && request.method === 'POST') {
    if (!omrUrl) return json({ error: 'OMR backend is not configured (missing OMR_SPACE_URL)' }, 503);
    try {
      // Forward Content-Type so FastAPI can parse the multipart boundary.
      const omrRes = await fetch(`${omrUrl}/predict`, {
        method: 'POST',
        body: request.body,
        headers: {
          'Content-Type': request.headers.get('Content-Type') || '',
          'Accept': 'application/json',
        },
        duplex: 'half',
      });
      if (!omrRes.ok) return json({ error: `OMR Server Error: ${await omrRes.text()}` }, omrRes.status);
      return new Response(await omrRes.text(), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    } catch (err) {
      return json({ error: `Failed to contact OMR backend: ${err.message}` }, 502);
    }
  }

  if (url.pathname.startsWith('/api/sheets/omr/status/') && request.method === 'GET') {
    if (!omrUrl) return json({ error: 'OMR backend is not configured (missing OMR_SPACE_URL)' }, 503);
    const taskId = url.pathname.split('/').pop();
    try {
      const omrRes = await fetch(`${omrUrl}/status/${taskId}`);
      if (!omrRes.ok) return json({ error: `OMR Server Error: ${await omrRes.text()}` }, omrRes.status);
      return new Response(await omrRes.text(), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    } catch (err) {
      return json({ error: `Failed to contact OMR backend: ${err.message}` }, 502);
    }
  }

  const sheetId = url.pathname.split('/').filter(Boolean)[2] || '';

  if (request.method === 'GET' && !sheetId) {
    const { results } = await env.DB.prepare(
      'SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM sheets WHERE user_id = ? ORDER BY updated_at DESC'
    ).bind(userId).all();

    return json(results.map(row => ({
      id: row.id,
      title: row.title,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    })), 200, { 'X-Rym-Quota-Limit': String(MAX_SHEETS_PER_ACCOUNT), 'X-Rym-Quota-Used': String(results.length) });
  }

  if (request.method === 'GET' && sheetId) {
    const row = await env.DB.prepare(
      'SELECT id, title, data, created_at AS createdAt, updated_at AS updatedAt FROM sheets WHERE id = ? AND user_id = ?'
    ).bind(sheetId, userId).first();

    if (!row) return json({ error: 'Not found' }, 404);
    return json({
      id: row.id,
      title: row.title,
      data: JSON.parse(row.data),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    });
  }

  if (request.method === 'POST') {
    const body = await request.json();
    const sheet = normalizeSheet(body);
    const used = await env.DB.prepare('SELECT COUNT(*) AS count FROM sheets WHERE user_id = ?').bind(userId).first();
    if (Number(used?.count || 0) >= MAX_SHEETS_PER_ACCOUNT) return json({ error: 'Sheet quota reached', limit: MAX_SHEETS_PER_ACCOUNT, used: Number(used?.count || 0) }, 409);
    const dataJson = JSON.stringify(sheet.data);
    if (new TextEncoder().encode(dataJson).byteLength > MAX_SHEET_BYTES) return json({ error: 'Sheet is too large', maxBytes: MAX_SHEET_BYTES }, 413);
    const id = crypto.randomUUID();
    const now = Date.now();
    await env.DB.prepare(
      'INSERT INTO sheets (id, user_id, title, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(id, userId, sheet.title, dataJson, now, now).run();
    return json({ id, title: sheet.title, data: sheet.data, createdAt: now, updatedAt: now }, 201);
  }

  if (request.method === 'PUT' && sheetId) {
    const body = await request.json();
    const sheet = normalizeSheet(body);
    const dataJson = JSON.stringify(sheet.data);
    if (new TextEncoder().encode(dataJson).byteLength > MAX_SHEET_BYTES) return json({ error: 'Sheet is too large', maxBytes: MAX_SHEET_BYTES }, 413);
    const now = Date.now();
    const result = await env.DB.prepare(
      'UPDATE sheets SET title = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).bind(sheet.title, dataJson, now, sheetId, userId).run();
    if (result.meta?.changes === 0) {
      return json({ error: 'Not found' }, 404);
    }
    return json({ id: sheetId, title: sheet.title, data: sheet.data, updatedAt: now });
  }

  if (request.method === 'DELETE' && sheetId) {
    await env.DB.prepare('DELETE FROM sheets WHERE id = ? AND user_id = ?').bind(sheetId, userId).run();
    return json({ ok: true });
  }

  return json({ error: 'Method not allowed' }, 405);
}

async function ensureSchema(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS sheets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();

  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_sheets_user_updated
      ON sheets(user_id, updated_at DESC)
  `).run();
}

function normalizeSheet(body) {
  if (!body || typeof body !== 'object') {
    return { title: 'Untitled composition', data: {} };
  }

  return {
    title: String(body.title || 'Untitled composition').trim().slice(0, 120) || 'Untitled composition',
    data: body.data && typeof body.data === 'object' ? body.data : {}
  };
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extraHeaders }
  });
}


async function handleSecondChairAI(request, env) {
  const { systemPrompt = '', userPrompt = '' } = await request.json().catch(() => ({}));
  if (!userPrompt) return json({ error: 'Missing userPrompt' }, 400);

  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser request: ${userPrompt}` }] }],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    if (!res.ok) return json({ error: `Gemini error (${res.status})` }, 502);
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }

  if (env.OPENAI_API_KEY) {
    const res = await fetch(env.OPENAI_ENDPOINT || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });
    if (!res.ok) return json({ error: `OpenAI error (${res.status})` }, 502);
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content || '{}';
    return new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }

  return json({ error: 'Workspace Cloud AI is not configured (using local Theory Engine)' }, 501);
}
