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

test('Review removal requires admin auth, locks first-run setup, avoids wildcard CORS, and revokes on logout', async () => {
  const { createBetaAdmin } = require('../lib/beta-admin');
  const envAdmin = createBetaAdmin({ envPassword: () => 'ServerSecret123!' });
  await assert.rejects(() => envAdmin.setupInitialPassword('AttemptOverride99'), (err) => err.status === 409);
  const envSession = await envAdmin.login('ServerSecret123!');
  assert.equal(envAdmin.verifyRequest({ headers: { authorization: `Bearer ${envSession.token}` } }), true);

  const srv = await startServer();
  try {
    // Submit a review to delete
    const created = await (await fetch(`${srv.baseUrl}/api/beta/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testerName: 'Moderator Target',
        featureKey: 'general',
        rating: 2,
        note: 'This test review should be removable by an admin.'
      })
    })).json();
    const reviewId = created.feedback.id;

    // Unauthenticated delete is rejected and has no wildcard CORS header
    const unauthDel = await fetch(`${srv.baseUrl}/api/beta/feedback/${encodeURIComponent(reviewId)}`, {
      method: 'DELETE'
    });
    assert.equal(unauthDel.status, 401);
    assert.equal(unauthDel.headers.get('access-control-allow-origin'), null);

    // Reject short first-run password
    const weakSetup = await fetch(`${srv.baseUrl}/api/beta/admin/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'short' })
    });
    assert.equal(weakSetup.status, 400);

    // Claim initial admin password
    const setupRes = await fetch(`${srv.baseUrl}/api/beta/admin/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MyAdminPassword42!' })
    });
    assert.equal(setupRes.status, 201);
    const { token } = await setupRes.json();
    assert.ok(token && token.length >= 32);

    // Second setup attempt is locked
    const lockedSetup = await fetch(`${srv.baseUrl}/api/beta/admin/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AnotherPassword99!' })
    });
    assert.equal(lockedSetup.status, 409);

    // Wrong login password rejected
    const badLogin = await fetch(`${srv.baseUrl}/api/beta/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'WrongPassword!' })
    });
    assert.equal(badLogin.status, 401);

    // Authenticated delete removes the review
    const delRes = await fetch(`${srv.baseUrl}/api/beta/feedback/${encodeURIComponent(reviewId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(delRes.status, 200);

    // Deleting again returns 404
    const delAgain = await fetch(`${srv.baseUrl}/api/beta/feedback/${encodeURIComponent(reviewId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(delAgain.status, 404);

    // Review no longer appears in public status
    const status = await (await fetch(`${srv.baseUrl}/api/beta/status`)).json();
    assert.equal(status.recentFeedback.some((f) => f.id === reviewId), false);

    // Logout revokes token
    const logoutRes = await fetch(`${srv.baseUrl}/api/beta/admin/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(logoutRes.status, 200);

    const postLogoutDel = await fetch(`${srv.baseUrl}/api/beta/feedback/${encodeURIComponent(reviewId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(postLogoutDel.status, 401);
  } finally {
    await srv.close();
  }
});

test('Admin password change and single-use reset code enforce auth, attempt limit, and session invalidation', async () => {
  const { createBetaAdmin } = require('../lib/beta-admin');
  const admin = createBetaAdmin({ envResetKey: () => 'RecoveryKey_XYZ_987' });
  const initial = await admin.setupInitialPassword('FirstPassword123!');

  // Unauthenticated password change fails
  await assert.rejects(() => admin.changePassword('bad-token', 'NewPassword456!'), (err) => err.status === 401);

  // Signed-in admin can change password and old token is revoked
  const rotated = await admin.changePassword(initial.token, 'SecondPassword456!');
  assert.equal(admin.verifyRequest({ headers: { authorization: `Bearer ${initial.token}` } }), false);
  assert.equal(admin.verifyRequest({ headers: { authorization: `Bearer ${rotated.token}` } }), true);

  // Issue single-use reset code and confirm 5 wrong attempts wipe it
  const issued = admin.createResetToken();
  assert.equal(issued.ok, true);
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => admin.resetPasswordWithCode('wrong-code', 'ThirdPassword789!'), (err) => err.status === 401);
  }
  await assert.rejects(() => admin.resetPasswordWithCode(issued.code, 'ThirdPassword789!'), (err) => err.status === 401);

  // Fresh single-use reset code works once and cannot be reused
  const issued2 = admin.createResetToken();
  const afterReset = await admin.resetPasswordWithCode(issued2.code, 'ThirdPassword789!');
  assert.equal(admin.verifyRequest({ headers: { authorization: `Bearer ${rotated.token}` } }), false);
  assert.equal(admin.verifyRequest({ headers: { authorization: `Bearer ${afterReset.token}` } }), true);
  await assert.rejects(() => admin.resetPasswordWithCode(issued2.code, 'FourthPassword000!'), (err) => err.status === 401);

  // Recovery key works when configured
  const afterRecovery = await admin.resetPasswordWithCode('RecoveryKey_XYZ_987', 'FinalPassword999!');
  assert.equal(admin.verifyRequest({ headers: { authorization: `Bearer ${afterRecovery.token}` } }), true);
  const reLogin = await admin.login('FinalPassword999!');
  assert.ok(reLogin.token);
});

test('POST /api/beta/admin/reset and change-password reject unauthenticated calls and omit wildcard CORS', async () => {
  const srv = await startServer();
  try {
    const chgUnauth = await fetch(`${srv.baseUrl}/api/beta/admin/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: 'AttemptChange123!' })
    });
    assert.equal(chgUnauth.status, 401);
    assert.equal(chgUnauth.headers.get('access-control-allow-origin'), null);

    const resetBad = await fetch(`${srv.baseUrl}/api/beta/admin/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'not-a-valid-code', newPassword: 'AttemptReset123!' })
    });
    assert.equal(resetBad.status, 401);
    assert.equal(resetBad.headers.get('access-control-allow-origin'), null);
  } finally {
    await srv.close();
  }
});
