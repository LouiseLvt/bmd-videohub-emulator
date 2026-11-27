'use strict';

/**
 * Model presets. Selecting a preset fills the device settings; every value
 * (model name, sizes, extra port types) can still be edited afterwards.
 * Model names mimic what real units report in the VIDEOHUB DEVICE block.
 */
const PRESETS = [
  { id: 'vh-10-12g',     label: 'Videohub 10x10 12G',            modelName: 'Blackmagic Videohub 10x10 12G',             inputs: 10,  outputs: 10 },
  { id: 'smart-12',      label: 'Smart Videohub 12x12',          modelName: 'Blackmagic Smart Videohub 12 x 12',         inputs: 12,  outputs: 12 },
  { id: 'cleanswitch-12',label: 'Smart Videohub CleanSwitch 12x12', modelName: 'Blackmagic Smart Videohub CleanSwitch 12 x 12', inputs: 12, outputs: 12 },
  { id: 'micro-16',      label: 'Micro Videohub 16x16',          modelName: 'Blackmagic Micro Videohub',                 inputs: 16,  outputs: 16 },
  { id: 'smart-20',      label: 'Smart Videohub 20x20',          modelName: 'Blackmagic Smart Videohub 20 x 20',         inputs: 20,  outputs: 20 },
  { id: 'vh-20-12g',     label: 'Videohub 20x20 12G',            modelName: 'Blackmagic Videohub 20x20 12G',             inputs: 20,  outputs: 20 },
  { id: 'smart-40',      label: 'Smart Videohub 40x40',          modelName: 'Blackmagic Smart Videohub 40 x 40',         inputs: 40,  outputs: 40 },
  { id: 'smart-12g-40',  label: 'Smart Videohub 12G 40x40',      modelName: 'Blackmagic Smart Videohub 12G 40x40',       inputs: 40,  outputs: 40 },
  { id: 'vh-40-12g',     label: 'Videohub 40x40 12G',            modelName: 'Blackmagic Videohub 40x40 12G',             inputs: 40,  outputs: 40 },
  { id: 'universal-72',  label: 'Universal Videohub 72',         modelName: 'Blackmagic Universal Videohub 72',          inputs: 72,  outputs: 72 },
  { id: 'vh-80-12g',     label: 'Videohub 80x80 12G',            modelName: 'Blackmagic Videohub 80x80 12G',             inputs: 80,  outputs: 80 },
  { id: 'vh-120-12g',    label: 'Videohub 120x120 12G',          modelName: 'Blackmagic Videohub 120x120 12G',           inputs: 120, outputs: 120 },
  { id: 'universal-288', label: 'Universal Videohub 288',        modelName: 'Blackmagic Universal Videohub 288',         inputs: 288, outputs: 288 },
  { id: 'custom',        label: 'Custom size…',                  modelName: 'Blackmagic Videohub Emulator',              inputs: 32,  outputs: 32 },
];

const DEFAULT_PRESET = 'smart-12g-40';

module.exports = { PRESETS, DEFAULT_PRESET };
