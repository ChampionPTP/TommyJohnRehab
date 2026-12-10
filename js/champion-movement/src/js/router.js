// Stand-in for the Training app's router. The test runner calls go() once,
// when the athlete taps the button under the results: that ends the test.
import { host } from './host/host.js';
export function go(path) { host.onExit?.('done', path); }
