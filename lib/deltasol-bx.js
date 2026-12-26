'use strict';

const vbus = require('resol-vbus');

// RESOL RPT https://www.resol.de/software/RPT/Files/BX_3.03.zip
// Other BX firmware versions also report 0x7421. Match the live version field.
function firmware(data) {
    const field = data.find(item => item.addressId === 0x7421 &&
        item.id === '00_0010_7421_10_0100_052_2_0');
    return field && Number.isFinite(field.rawValue) ? field.rawValue.toFixed(2) : null;
}

// Compatibility with resol-vbus 0.29, which only includes the BX Plus.
async function optimizer(options, setup) {
    if (options.deviceAddress !== 0x7421 || options.version !== '3.03') return null;
    const native = await vbus.ConfigurationOptimizerFactory.createOptimizer(options);
    if (native) return native;
    class BX303 extends vbus.BaseConfigurationOptimizer {
        optimizeConfiguration() {}
    }
    BX303.configurationData = {values: setup.fct.map(({cmd, index}) => ({id: cmd, index}))};
    return new BX303();
}

function validAction(setup, id, value) {
    const dp = setup.dp.find(item => item.dpName === id);
    return !!dp && Number.isInteger(value) && value >= dp.min && value <= dp.max &&
        (!dp.step || value % dp.step === 0);
}

async function readValue(connection, index) {
    const reply = await connection.getValueById(0x7421, index, {timeout: 650, tries: 1});
    if (!reply || reply.command !== 0x0100 || reply.valueId !== index) {
        throw new Error('Missing BX read confirmation at ' + index);
    }
    return reply.value;
}

async function transfer(connection, version, setup, action) {
    if (action && !validAction(setup, action.id, action.value)) throw new Error('Invalid BX action');
    const mapper = await optimizer({deviceAddress: 0x7421, version}, setup);
    if (!mapper) throw new Error('Unsupported BX firmware');
    const fields = await mapper.completeConfiguration(setup.fct.map(f => ({valueId: f.cmd})));
    const offer = await connection.waitForFreeBus(18000);
    if (!offer || offer.sourceAddress !== 0x7421) throw new Error('No BX bus offer');
    try {
        const values = {};
        for (const field of fields) {
            values[field.valueId] = await readValue(connection, field.valueIndex);
        }
        if (action) {
            const {id, value} = action;
            const index = fields.find(f => f.valueId === id).valueIndex;
            if (!validAction(setup, id, values[id])) throw new Error('Unexpected BX parameter value');
            const channel = id.slice(-1);
            if ((id.startsWith('Min') && value > values['MaxDrehzahl' + channel]) ||
                (id.startsWith('Max') && value < values['MinDrehzahl' + channel])) {
                throw new Error('Conflicting BX speed limits');
            }
            const ack = await connection.setValueById(0x7421, index, value, {save: false, tries: 1});
            if (!ack || ack.command !== 0x0100 || ack.valueId !== index || ack.value !== value) {
                throw new Error('Missing BX write confirmation at ' + index);
            }
            values[id] = await readValue(connection, index);
            if (values[id] !== value) throw new Error('BX readback mismatch at ' + index);
        }
        return values;
    } finally {
        await connection.releaseBus(0x7421, {tries: 1, timeout: 1400});
    }
}

module.exports = {firmware, optimizer, validAction, transfer};
