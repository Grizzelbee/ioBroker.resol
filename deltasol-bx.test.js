'use strict';

const assert = require('assert');
const fs = require('fs');
const bx = require('./lib/deltasol-bx');
const setup = JSON.parse(fs.readFileSync(require.resolve('./lib/resol-setup/deltasol-bx.js'), 'utf8'));

function bus() {
    const values = new Map([[384, 20], [400, 100], [8304, 1]]);
    return {
        writes: [],
        waitForFreeBus: async () => ({sourceAddress: 0x7421}),
        getValueById: async (address, valueId) => ({command: 0x0100, valueId, value: values.get(valueId) || 0}),
        async setValueById(address, valueId, value, options) {
            this.writes.push({address, valueId, value, options});
            values.set(valueId, value);
            return {command: 0x0100, valueId, value};
        },
        async releaseBus() { this.released = true; }
    };
}

describe('DeltaSol BX 3.03', () => {
    it('matches the firmware field including numeric rounding', () => {
        const version = {id: '00_0010_7421_10_0100_052_2_0', addressId: 0x7421, rawValue: 3.0300000000000002};
        assert.strictEqual(bx.firmware([version]), '3.03');
        assert.strictEqual(bx.firmware([]), null);
    });
    it('reads the heat dissipation option without writing on startup', async () => {
        const c = bus();
        const result = await bx.transfer(c, '3.03', setup);
        assert.strictEqual(result.OWaermeabfuhr1, 1);
        assert.strictEqual(Object.keys(result).length, 11);
        assert.deepStrictEqual(c.writes, []);
        assert(c.released);
    });
    it('writes one parameter and verifies the returned value', async () => {
        const c = bus();
        const result = await bx.transfer(c, '3.03', setup, {id: 'Handbetrieb4', value: 2});
        assert.strictEqual(result.Handbetrieb4, 2);
        assert.deepStrictEqual(c.writes, [{address: 0x7421, valueId: 371, value: 2, options: {save: false, tries: 1}}]);
        assert(c.released);
    });
    it('rejects unknown firmware, stale action IDs and invalid values', async () => {
        const c = bus();
        await assert.rejects(bx.transfer(c, '4.01', setup));
        for (const [id, value] of [['Relais4', true], ['Pumpe1', 1], ['Handbetrieb4', 3],
            ['MinDrehzahl3', 25], ['MaxDrehzahl1', 77], ['OWaermeabfuhr1', 2]]) {
            await assert.rejects(bx.transfer(c, '3.03', setup, {id, value}));
        }
        assert.deepStrictEqual(c.writes, []);
    });
    it('does not acknowledge unconfirmed writes', async () => {
        for (const response of [null, {command: 0x0100, valueId: 371, value: 1}]) {
            const c = bus();
            c.setValueById = async () => response;
            await assert.rejects(bx.transfer(c, '3.03', setup, {id: 'Handbetrieb4', value: 1}), /confirmation|mismatch/);
            assert(c.released);
        }
    });
});

describe('BX bus safety', () => {
    it('does not write on another controller or after a failed read', async () => {
        const c = bus();
        const action = {id: 'Handbetrieb1', value: 1};
        c.waitForFreeBus = async () => ({sourceAddress: 0x7112});
        await assert.rejects(bx.transfer(c, '3.03', setup, action), /offer/);
        c.waitForFreeBus = async () => ({sourceAddress: 0x7421});
        c.getValueById = async () => null;
        await assert.rejects(bx.transfer(c, '3.03', setup, action), /read confirmation/);
        assert(c.released);
        assert.deepStrictEqual(c.writes, []);
    });
    it('checks both speed bounds against the current settings', async () => {
        const c = bus();
        const read = c.getValueById;
        c.getValueById = async (a, i) => ({...await read(a, i), value: 50});
        for (const [id, value] of [['MaxDrehzahl1', 45], ['MinDrehzahl1', 55]]) {
            await assert.rejects(bx.transfer(c, '3.03', setup, {id, value}), /Conflicting/);
        }
        assert.deepStrictEqual(c.writes, []);
    });
});
