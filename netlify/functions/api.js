'use strict';

const { getStore } = require('@netlify/blobs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'sales-training-jwt-secret-2024';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonResp(statusCode, body, extra = {}) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS, ...extra },
    body: JSON.stringify(body),
  };
}

async function seedIfNeeded(db) {
  const seeded = await db.get('flag:seeded');
  if (seeded === '1') return;

  const seedUsers = [
    { id: '1', email: 'e-lennard@web.de',       password: 'WebSales2024!',  role: 'admin',   name: 'Lennard'  },
    { id: '2', email: 'kalteraviolii@gmail.com', password: 'L5NBwn2CweMQ',  role: 'student', name: 'Kalterar' },
    { id: '3', email: 'franz@salesflow.de',      password: 'Franz#Sales09', role: 'student', name: 'Franz'    },
  ];

  const emailIndex = {};
  await Promise.all(seedUsers.map(async (u) => {
    const password_hash = await bcrypt.hash(u.password, 8);
    const userData = {
      id: u.id, email: u.email, password_hash,
      role: u.role, name: u.name,
      created_at: new Date().toISOString(),
    };
    emailIndex[u.email] = u.id;
    return db.set(`user:${u.id}`, JSON.stringify(userData));
  }));

  await Promise.all([
    db.set('index:emails', JSON.stringify(emailIndex)),
    db.set('counter:users', '3'),
    db.set('counter:leads', '0'),
    db.set('index:leads', JSON.stringify({})),
    db.set('flag:seeded', '1'),
  ]);
}

async function getAuthedUser(event, db) {
  const headers = event.headers || {};
  const authHeader = headers['authorization'] || headers['Authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  try {
    const payload = jwt.verify(authHeader.slice(7), JWT_SECRET);
    const userStr = await db.get(`user:${payload.id}`);
    return userStr ? JSON.parse(userStr) : null;
  } catch {
    return null;
  }
}

async function getAllLeads(db) {
  const indexStr = await db.get('index:leads');
  if (!indexStr) return [];
  const index = JSON.parse(indexStr);
  const ids = Object.keys(index);
  if (!ids.length) return [];
  const results = await Promise.all(ids.map(id => db.get(`lead:${id}`)));
  return results.filter(Boolean).map(s => JSON.parse(s));
}

async function getAllUsers(db) {
  const cur = parseInt(await db.get('counter:users') || '0');
  if (!cur) return [];
  const results = await Promise.all(
    Array.from({ length: cur }, (_, i) => db.get(`user:${i + 1}`))
  );
  return results.filter(Boolean).map(s => JSON.parse(s));
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: CORS, body: '' };
  }

  const db = getStore({ name: 'app-data' });

  try { await seedIfNeeded(db); } catch (e) { console.error('Seed error:', e.message); }

  const method = event.httpMethod;
  const rawPath = event.path || '/';
  const path = rawPath
    .replace(/^\/.netlify\/functions\/api/, '')
    .replace(/^\/api/, '') || '/';

  let body = {};
  if (event.body) {
    try { body = JSON.parse(event.body); } catch { body = {}; }
  }

  // ── Public: POST /login ───────────────────────────────────────────────────
  if (method === 'POST' && path === '/login') {
    const { email, password } = body;
    if (!email || !password) return jsonResp(400, { error: 'Email and password required' });

    const emailIndexStr = await db.get('index:emails');
    if (!emailIndexStr) return jsonResp(401, { error: 'Invalid credentials' });
    const emailIndex = JSON.parse(emailIndexStr);
    const userId = emailIndex[email];
    if (!userId) return jsonResp(401, { error: 'Invalid credentials' });

    const userStr = await db.get(`user:${userId}`);
    if (!userStr) return jsonResp(401, { error: 'Invalid credentials' });
    const user = JSON.parse(userStr);

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return jsonResp(401, { error: 'Invalid credentials' });

    const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    return jsonResp(200, { token, role: user.role, email: user.email, name: user.name, id: user.id });
  }

  // ── Protected routes ──────────────────────────────────────────────────────
  const user = await getAuthedUser(event, db);
  if (!user) return jsonResp(401, { error: 'Unauthorized' });

  // GET /leads
  if (method === 'GET' && path === '/leads') {
    const leads = await getAllLeads(db);
    let result = user.role === 'admin' ? leads : leads.filter(l => l.owner_id === user.id);

    if (user.role === 'admin') {
      const users = await getAllUsers(db);
      const userMap = Object.fromEntries(users.map(u => [u.id, u]));
      result = result.map(l => ({
        ...l,
        owner_name:  userMap[l.owner_id]?.name  || 'Unbekannt',
        owner_email: userMap[l.owner_id]?.email || '',
      }));
    }
    return jsonResp(200, result);
  }

  // POST /leads/import
  if (method === 'POST' && path === '/leads/import') {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const { leads: leadsData, owner_id } = body;
    if (!Array.isArray(leadsData) || !leadsData.length || !owner_id) {
      return jsonResp(400, { error: 'Invalid payload' });
    }

    const [curStr, indexStr] = await Promise.all([
      db.get('counter:leads'),
      db.get('index:leads'),
    ]);
    const cur = parseInt(curStr || '0');
    const index = JSON.parse(indexStr || '{}');
    const now = new Date().toISOString();

    await Promise.all(leadsData.map(async (leadData, i) => {
      const id = String(cur + i + 1);
      const lead = {
        id,
        lead_nr:     leadData.lead_nr     || `#${id}`,
        name:        leadData.name        || '',
        address:     leadData.address     || '',
        city:        leadData.city        || '',
        phone:       leadData.phone       || '',
        email:       leadData.email       || '',
        website:     leadData.website     || '',
        branche:     leadData.branche     || '',
        bewertung:   leadData.bewertung   || '',
        probleme:    leadData.probleme    || '',
        verkaufstipp:leadData.verkaufstipp|| '',
        status:      'nicht_angerufen',
        owner_id,
        created_at:  now,
        updated_at:  now,
      };
      index[id] = true;
      return db.set(`lead:${id}`, JSON.stringify(lead));
    }));

    await Promise.all([
      db.set('counter:leads', String(cur + leadsData.length)),
      db.set('index:leads', JSON.stringify(index)),
    ]);
    return jsonResp(200, { imported: leadsData.length });
  }

  // PATCH /leads/:id/status
  const statusM = path.match(/^\/leads\/([^/]+)\/status$/);
  if (method === 'PATCH' && statusM) {
    const leadId = statusM[1];
    const { status } = body;
    const valid = ['nicht_angerufen', 'angerufen', 'termin', 'abgelehnt'];
    if (!valid.includes(status)) return jsonResp(400, { error: 'Invalid status' });

    const leadStr = await db.get(`lead:${leadId}`);
    if (!leadStr) return jsonResp(404, { error: 'Lead not found' });
    const lead = JSON.parse(leadStr);
    if (user.role !== 'admin' && lead.owner_id !== user.id) return jsonResp(403, { error: 'Forbidden' });

    lead.status = status;
    lead.updated_at = new Date().toISOString();
    await db.set(`lead:${leadId}`, JSON.stringify(lead));
    return jsonResp(200, lead);
  }

  // PATCH /leads/:id/assign
  const assignM = path.match(/^\/leads\/([^/]+)\/assign$/);
  if (method === 'PATCH' && assignM) {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const leadId = assignM[1];
    const { owner_id } = body;
    if (!owner_id) return jsonResp(400, { error: 'owner_id required' });

    const leadStr = await db.get(`lead:${leadId}`);
    if (!leadStr) return jsonResp(404, { error: 'Lead not found' });
    const lead = JSON.parse(leadStr);
    lead.owner_id = owner_id;
    lead.updated_at = new Date().toISOString();
    await db.set(`lead:${leadId}`, JSON.stringify(lead));
    return jsonResp(200, lead);
  }

  // POST /leads/:id/notes
  const notesPostM = path.match(/^\/leads\/([^/]+)\/notes$/);
  if (method === 'POST' && notesPostM) {
    const leadId = notesPostM[1];
    const { text } = body;
    if (!text?.trim()) return jsonResp(400, { error: 'Text required' });

    const leadStr = await db.get(`lead:${leadId}`);
    if (!leadStr) return jsonResp(404, { error: 'Lead not found' });
    const lead = JSON.parse(leadStr);
    if (user.role !== 'admin' && lead.owner_id !== user.id) return jsonResp(403, { error: 'Forbidden' });

    const ts = Date.now();
    const note = {
      lead_id: leadId, user_id: user.id, user_name: user.name,
      text: text.trim(), created_at: new Date(ts).toISOString(),
    };
    await db.set(`note:${leadId}:${ts}`, JSON.stringify(note));
    return jsonResp(201, note);
  }

  // GET /leads/:id/notes
  const notesGetM = path.match(/^\/leads\/([^/]+)\/notes$/);
  if (method === 'GET' && notesGetM) {
    const leadId = notesGetM[1];
    const leadStr = await db.get(`lead:${leadId}`);
    if (!leadStr) return jsonResp(404, { error: 'Lead not found' });
    const lead = JSON.parse(leadStr);
    if (user.role !== 'admin' && lead.owner_id !== user.id) return jsonResp(403, { error: 'Forbidden' });

    const { blobs } = await db.list({ prefix: `note:${leadId}:` });
    const noteStrings = await Promise.all(blobs.map(b => db.get(b.key)));
    const notes = noteStrings.filter(Boolean).map(s => JSON.parse(s));
    notes.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return jsonResp(200, notes);
  }

  // GET /admin/users
  if (method === 'GET' && path === '/admin/users') {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const [users, leads] = await Promise.all([getAllUsers(db), getAllLeads(db)]);
    const leadCounts = {};
    leads.forEach(l => { leadCounts[l.owner_id] = (leadCounts[l.owner_id] || 0) + 1; });
    return jsonResp(200, users.map(u => ({
      id: u.id, name: u.name, email: u.email, role: u.role,
      created_at: u.created_at, lead_count: leadCounts[u.id] || 0,
    })));
  }

  // POST /admin/users
  if (method === 'POST' && path === '/admin/users') {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const { email, password, name } = body;
    if (!email || !password || !name) return jsonResp(400, { error: 'email, password, name required' });

    const emailIndexStr = await db.get('index:emails');
    const emailIndex = JSON.parse(emailIndexStr || '{}');
    if (emailIndex[email]) return jsonResp(409, { error: 'Email bereits vorhanden' });

    const curStr = await db.get('counter:users');
    const newId = String(parseInt(curStr || '0') + 1);
    const password_hash = await bcrypt.hash(password, 8);
    const newUser = {
      id: newId, email, password_hash, role: 'student', name,
      created_at: new Date().toISOString(),
    };
    emailIndex[email] = newId;

    await Promise.all([
      db.set(`user:${newId}`, JSON.stringify(newUser)),
      db.set('index:emails', JSON.stringify(emailIndex)),
      db.set('counter:users', newId),
    ]);
    return jsonResp(201, { id: newId, email, name, role: 'student', created_at: newUser.created_at, lead_count: 0 });
  }

  // DELETE /admin/users/:id
  const deleteUserM = path.match(/^\/admin\/users\/([^/]+)$/);
  if (method === 'DELETE' && deleteUserM) {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const targetId = deleteUserM[1];
    const targetStr = await db.get(`user:${targetId}`);
    if (!targetStr) return jsonResp(404, { error: 'User not found' });
    const target = JSON.parse(targetStr);
    if (target.role === 'admin') return jsonResp(400, { error: 'Cannot delete admin' });

    const leads = await getAllLeads(db);
    const now = new Date().toISOString();
    await Promise.all(
      leads.filter(l => l.owner_id === targetId).map(lead => {
        lead.owner_id = '1';
        lead.updated_at = now;
        return db.set(`lead:${lead.id}`, JSON.stringify(lead));
      })
    );

    const emailIndexStr = await db.get('index:emails');
    const emailIndex = JSON.parse(emailIndexStr || '{}');
    delete emailIndex[target.email];

    await Promise.all([
      db.delete(`user:${targetId}`),
      db.set('index:emails', JSON.stringify(emailIndex)),
    ]);
    return jsonResp(200, { deleted: targetId });
  }

  // GET /admin/stats
  if (method === 'GET' && path === '/admin/stats') {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const [users, leads] = await Promise.all([getAllUsers(db), getAllLeads(db)]);
    const stats = {};
    users.forEach(u => {
      stats[u.id] = { name: u.name, nicht_angerufen: 0, angerufen: 0, termin: 0, abgelehnt: 0 };
    });
    leads.forEach(l => {
      if (stats[l.owner_id]) stats[l.owner_id][l.status] = (stats[l.owner_id][l.status] || 0) + 1;
    });
    return jsonResp(200, stats);
  }

  // GET /admin/export
  if (method === 'GET' && path === '/admin/export') {
    if (user.role !== 'admin') return jsonResp(403, { error: 'Forbidden' });
    const [leads, users] = await Promise.all([getAllLeads(db), getAllUsers(db)]);
    const userMap = Object.fromEntries(users.map(u => [u.id, u]));
    const esc = v => `"${String(v || '').replace(/"/g, '""').replace(/\n/g, ' ')}"`;
    const hdrs = ['lead_nr','name','address','city','phone','email','website','branche','bewertung','probleme','verkaufstipp','status','owner_name','created_at','updated_at'];
    const rows = leads.map(l => [
      esc(l.lead_nr), esc(l.name), esc(l.address), esc(l.city),
      esc(l.phone), esc(l.email), esc(l.website), esc(l.branche),
      esc(l.bewertung), esc(l.probleme), esc(l.verkaufstipp), esc(l.status),
      esc(userMap[l.owner_id]?.name || ''), esc(l.created_at), esc(l.updated_at),
    ].join(','));
    const csv = [hdrs.join(','), ...rows].join('\r\n');
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="leads.csv"',
        ...CORS,
      },
      body: csv,
    };
  }

  return jsonResp(404, { error: 'Not found' });
};
