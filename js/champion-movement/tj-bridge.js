// Champion movement test → Tommy John app.
// Load in index.html (classic script):  <script src="js/champion-movement/tj-bridge.js"></script>
//
//   ChampMovement.openElbowTest({ surgerySide: 'L' | 'R', returnTo: '#measure', other: { flex, ext } })
//       Opens the elbow test (the Training app's movement test, full screen).
//       With `other` (the other arm's last reading), only the surgical arm is
//       measured and compared with it (Anthony, Dec 11 2026: after the very
//       first measure, only the surgical arm).
//       The app comes back to index.html + returnTo when the athlete is done.
//   ChampMovement.takeElbowResult()
//       The result saved by the last test, or null. Clears it, so call once.
//   ChampMovement.toRomRecords(result, { date })
//       That result as the app's S.rom entries:
//       [{ d, arm: 'op' | 'oth', side: 'L' | 'R', flex, ext, reps: [[flex, ext], …], src: 'champion-test' }]
//       (one per arm that was measured; arm is decided by the surgery side).
(function () {
  var KEY = 'champ.movement.elbow.pending';
  var BASE = 'js/champion-movement/';
  function full(s) { return s === 'L' || s === 'left' ? 'left' : s === 'R' || s === 'right' ? 'right' : ''; }
  function openElbowTest(opts) {
    opts = opts || {};
    var ret = location.pathname.split('/').pop() || 'index.html';
    var url = BASE + 'elbow-test.html?surgery=' + encodeURIComponent(full(opts.surgerySide))
      + '&return=' + encodeURIComponent('../../' + ret + (opts.returnTo || '#measure'));
    var o = opts.other;
    if (full(opts.surgerySide) && o && isFinite(o.flex) && isFinite(o.ext)) {
      url += '&only=1&oflex=' + encodeURIComponent(Math.round(o.flex)) + '&oext=' + encodeURIComponent(Math.round(o.ext));
    }
    location.href = url;
  }
  function takeElbowResult() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); localStorage.removeItem(KEY); } catch (e) { return null; }
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function toRomRecords(result, opts) {
    if (!result) return [];
    var t = result.savedAt ? new Date(result.savedAt) : new Date();
    var d = (opts && opts.date) || (t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'));
    var surgery = full(result.surgerySide);
    var out = [];
    ['left', 'right'].forEach(function (side) {
      var m = result[side];
      if (!m) return;
      out.push({
        d: d,
        arm: surgery ? (side === surgery ? 'op' : 'oth') : (side === 'left' ? 'L' : 'R'),
        side: side === 'left' ? 'L' : 'R',
        flex: Math.round(m.flexionDeg),
        ext: Math.round(m.extensionDeg),
        reps: (m.repFlexionDeg || []).map(function (f, i) { return [Math.round(f), Math.round((m.repExtensionDeg || [])[i])]; }),
        src: 'champion-test',
      });
    });
    return out;
  }
  window.ChampMovement = { openElbowTest: openElbowTest, takeElbowResult: takeElbowResult, toRomRecords: toRomRecords };
})();
