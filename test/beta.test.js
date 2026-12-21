const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { app } = require('../server');

async function startServer() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('GET /beta and / render BETA badge near logo', async () => {
  const srv = await startServer();
  try {
    for (const p of ['/', '/history', '/theme-store', '/beta']) {
      const res = await fetch(`${srv.baseUrl}${p}`);
      assert.equal(res.status, 200, `${p} should return 200`);
      const html = await res.text();
      assert.match(html, /class="beta-tag"[^>]*>BETA</, `${p} should include BETA tag`);
    }
  } finally {
    await srv.close();
  }
});

test('Beta enrollment validates inputs, deduplicates email, and never leaks emails publicly', async () => {
  const srv = await startServer();
  try {
    // Reject invalid email
    const badRes = await fetch(`${srv.baseUrl}/api/beta/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Tester', email: 'not-an-email', platform: 'legacy-hw' })
    });
    assert.equal(badRes.status, 400);

    // Valid enrollment
    const joinRes = await fetch(`${srv.baseUrl}/api/beta/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Marek Beta', email: 'marek.secret@example.com', platform: 'legacy-hw' })
    });
    assert.equal(joinRes.status, 201);
    const joined = await joinRes.json();
    assert.equal(joined.tester.name, 'Marek Beta');
    assert.equal(joined.tester.platform, 'legacy-hw');
    assert.match(joined.tester.testerCode, /^SPL-BETA-[A-F0-9]{6}$/);
    assert.equal(joined.tester.alreadyEnrolled, false);
    assert.equal('email' in joined.tester, false);

    // Duplicate email returns existing code without error
    const dupRes = await fetch(`${srv.baseUrl}/api/beta/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Marek Again', email: 'MAREK.SECRET@example.com', platform: 'desktop-chrome' })
    });
    assert.equal(dupRes.status, 200);
    const dup = await dupRes.json();
    assert.equal(dup.tester.alreadyEnrolled, true);
    assert.equal(dup.tester.testerCode, joined.tester.testerCode);

    // Public status contains count and flags but never leaks email
    const statusRes = await fetch(`${srv.baseUrl}/api/beta/status`);
    assert.equal(statusRes.status, 200);
    const rawStatus = await statusRes.text();
    assert.equal(rawStatus.includes('marek.secret@example.com'), false);
    const status = JSON.parse(rawStatus);
    assert.ok(status.testerCount >= 1);
    assert.ok(Array.isArray(status.features) && status.features.length >= 4);
  } finally {
    await srv.close();
  }
});

test('Beta feedback validates note length and publishes safe public notes', async () => {
  const srv = await startServer();
  try {
    const shortRes = await fetch(`${srv.baseUrl}/api/beta/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testerName: 'Marek', featureKey: 'perf_lite', rating: 5, note: 'ok' })
    });
    assert.equal(shortRes.status, 400);

    const okRes = await fetch(`${srv.baseUrl}/api/beta/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testerName: 'Marek',
        featureKey: 'perf_lite',
        rating: 5,
        note: 'Lite mode feels very smooth on my 2015 laptop.'
      })
    });
    assert.equal(okRes.status, 201);
    const saved = await okRes.json();
    assert.equal(saved.feedback.featureKey, 'perf_lite');
    assert.equal(saved.feedback.rating, 5);

    const status = await (await fetch(`${srv.baseUrl}/api/beta/status`)).json();
    assert.ok(status.feedbackCount >= 1);
    assert.ok(status.recentFeedback.some((f) => f.note.includes('2015 laptop')));
  } finally {
    await srv.close();
  }
});
