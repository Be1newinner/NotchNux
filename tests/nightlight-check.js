// Run: gjs -m tests/nightlight-check.js  (exit 1 on the first failure)
import { within, hourText } from '../src/helpers/nightlight.js';

const eq = (a, b, what) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) {
        printerr(`FAIL: ${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
        imports.system.exit(1);
    }
};
eq([15.6, 20, 23, 3, 5.99, 6].map(t => within(t, 20, 6)), [false, true, true, true, true, false], 'over midnight');
eq([1, 9, 17].map(t => within(t, 8, 17)), [false, true, false], 'same day');
eq([15.65, 20, 5, 7].map(t => within(t, 15.65, 6)), [true, true, true, false], 'started early');
eq([20, 6, 0, 12, 6.5, 23.999].map(hourText), ['8 PM', '6 AM', '12 AM', '12 PM', '6:30 AM', '12 AM'], 'times');
print('nightlight-check: 4 checks passed');
