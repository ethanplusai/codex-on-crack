#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { CrackError, readInput, run } from './lib/io.mjs';
import { doctor } from './lib/readiness.mjs';
import { locations, readConfig } from './lib/config.mjs';
import { trial } from './lib/trial.mjs';
import { discover, optimize } from './lib/optimize.mjs';

const USAGE = 'Usage: optimize.mjs --task CATEGORY [--strategy balanced|quality|speed|conserve|subscription-only] [--role NAME] [--vision] [--min-context N] [--trials DIR] [--limits FILE] [--exec-help FILE] [--home DIR] [--codex-home DIR] [--profile NAME]';
run((argv) => {
  let values;
  try {
    const strings = ['task', 'strategy', 'role', 'min-context', 'trials', 'limits', 'exec-help', 'home', 'codex-home', 'profile'];
    ({ values } = parseArgs({ args: argv, options: {
      ...Object.fromEntries(strings.map(k => [k, { type: 'string' }])), vision: { type: 'boolean' },
    } }));
    if (Object.values(values).includes('') || (values['min-context'] && !/^[1-9][0-9]*$/.test(values['min-context']))) throw Error();
  } catch { throw new CrackError('usage', 'Invalid optimization arguments.', USAGE); }
  const input = (file) => {
    const data = readInput(file);
    if (!data || data.length > 1024 * 1024) throw new CrackError('invalid_input', 'Expected a local file up to 1 MiB.');
    return data.toString('utf8');
  };
  let limits;
  if (values.limits) {
    try { limits = JSON.parse(input(values.limits)); }
    catch { throw new CrackError('invalid_limits', 'Supply a readable limits JSON file.'); }
  }
  const readiness = doctor(values);
  const { config } = readConfig({ ...locations({ home: values.home, codexHome: values['codex-home'] }), profile: readiness.profile });
  const discovery = discover({ config, readiness, help: values['exec-help'] ? input(values['exec-help']) : null });
  return { ...optimize({
    task: values.task, role: values.role, strategy: values.strategy, vision: values.vision,
    minContext: values['min-context'] ? Number(values['min-context']) : undefined,
    readiness, limits, rows: values.trials ? trial('list', { dir: values.trials }).rows : [],
  }), discovery };
});
