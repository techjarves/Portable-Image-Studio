// Turns the lines that setup.ps1 and setup.sh write into what the setup page shows.
// A line is a word and its values, separated by tabs. docs/CONTRACT.md lists them.
import fs from 'node:fs'

const sizeOnDisk = file => { try { return fs.statSync(file).size } catch { return 0 } }
// Setup renames a finished download, so look under both names.
const arrived = file => sizeOnDisk(file) || sizeOnDisk(file.replace(/\.part$/, ''))
export const size = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`

function timeLeft(seconds) {
  if (seconds > 90) return `About ${Math.round(seconds / 60)} minutes left`
  return seconds > 9 ? `About ${Math.ceil(seconds / 10) * 10} seconds left` : 'A few seconds left'
}

const STAGES = ['', 'download', 'install', 'test']
const CARDS = { nvidia: 'NVIDIA found', other: 'Found', apple: 'Apple', none: 'None, so it will be slow' }

export function setupSteps(os, clock = Date.now) {
  let gpu = '', engines = [], current = null, failed = '', question = '', ready = false, note = '', samples = []
  const named = id => engines.find(item => item.id === id) || engines[engines.push({ id, files: [], stage: 0, result: '' }) - 1]

  const words = {
    gpu: id => { gpu = id },
    plan: list => { engines = []; current = null; for (const id of list.split(',').filter(Boolean)) named(id) },
    engine: id => { current = named(id); Object.assign(current, { files: [], stage: 1, result: '' }); samples = []; note = '' },
    file: (file, bytes) => { current?.files.push({ file, bytes: Number(bytes) || 0 }) },
    install: () => { if (current) current.stage = 2 },
    test: () => { if (current) current.stage = 3 },
    works: () => { if (current) Object.assign(current, { stage: 3, result: 'works' }) },
    fails: () => { if (current) current.result = 'fails' },
    note: text => { note = text; samples = [] },
    ask: id => { question = id },
    answered: () => { question = '' },
    failed: text => { failed = text || 'Something went wrong.' },
    retry: () => { failed = ''; note = ''; engines = []; current = null },
    ready: () => { ready = true },
  }

  function progress(engine) {
    const total = engine.files.reduce((sum, item) => sum + item.bytes, 0)
    if (!total) return null
    const done = Math.min(total, engine.files.reduce((sum, item) => sum + Math.min(item.bytes, arrived(item.file)), 0)), now = clock()
    const last = samples.at(-1)
    if (last && done > last.done) note = ''
    if (last && done < last.done) samples = []
    samples.push({ now, done })
    while (samples.length > 2 && now - samples[0].now > 8000) samples.shift()
    const speed = (done - samples[0].done) / ((now - samples[0].now) / 1000)
    return { part: done / total, text: `${size(done)} of ${size(total)}`, left: done === total ? 'Checking the download…' : note || (speed > 0 && now - samples[0].now > 1500 ? timeLeft((total - done) / speed) : '') }
  }

  function state(engine, stage) {
    if (engine.stage > stage || (engine.stage === stage && engine.result === 'works')) return 'done'
    if (engine.stage < stage) return 'wait'
    return engine.result === 'fails' || failed ? 'bad' : 'now'
  }

  function view() {
    const rows = [{ name: gpu ? 'Graphics card' : 'Looking for a graphics card', how: gpu ? 'done' : 'now', result: CARDS[gpu] || '' }]
    const [first = { id: '', files: [], stage: 0, result: '' }, ...others] = engines
    const total = first.files.reduce((sum, item) => sum + item.bytes, 0), loading = engine => engine.stage === 1 && !engine.result && engine.files.length ? progress(engine) : null
    const place = gpu === 'none' || first.id === 'cpu' ? 'this computer' : 'your graphics card'
    // Each step says what will happen, what is happening, or what has happened.
    const stages = [
      [{ wait: 'Download the image engine', now: 'Downloading the image engine', done: 'Image engine downloaded' }, total ? size(total) : 'Already here'],
      [{ wait: 'Install it', now: 'Installing…', done: 'Installed' }, ''],
      [{ wait: `Test it on ${place}`, now: `Testing it on ${place}`, done: `Tested on ${place}` }, 'Works'],
    ]
    stages.forEach(([names, result], i) => {
      const how = state(first, i + 1), name = names[how] || names.wait, bar = i === 0 && how === 'now' ? loading(first) : null
      rows.push({ name, how, bar, result: how === 'done' ? result : how === 'bad' && first.result === 'fails' ? (i === 2 ? 'Does not work here' : 'Did not finish') : '' })
    })
    others.forEach((engine, i) => {
      // When setup stopped, one failed download says enough.
      if (failed && engine.stage === 1) return
      const how = engine.result === 'works' ? 'done' : engine.stage ? (engine.result === 'fails' || failed ? 'bad' : 'now') : 'wait', bar = how === 'now' ? loading(engine) : null
      const spare = engines.slice(0, i + 1).some(item => item.result === 'works' || !item.result)
      rows.push({ name: spare ? { now: 'Adding a backup engine', done: 'Backup engine added' }[how] || 'Add a backup engine' : { now: 'Trying another engine', done: 'Another engine installed' }[how] || 'Try another engine', how, bar, result: how === 'done' ? 'Works' : how === 'bad' ? (engine.stage === 3 ? 'Does not work here' : 'Did not finish') : how === 'now' && !bar ? { install: 'Installing', test: 'Testing' }[STAGES[engine.stage]] || '' : '' })
    })
    if (failed && gpu && !rows.some(row => row.how === 'bad')) { const next = rows.find(row => row.how === 'wait'); if (next) next.how = 'bad' }

    const page = { rows, problem: '', buttons: [] }
    if (ready) return { ...page, title: 'Ready', gist: 'Opening the app…', note: '' }
    if (failed) return { ...page, title: 'Setup stopped', gist: 'What is downloaded is kept, so it continues from there.', problem: failed, note: '', buttons: [['retry', 'Try again']] }
    if (question === 'runtime') return { ...page, title: 'One more thing is needed', gist: 'The image engine needs the Visual C++ runtime, a free part of Windows from Microsoft. This PC does not have it. It is about 20 MB, installs into Windows, and Windows asks for your approval.', note: '', buttons: [['yes', 'Download and open it'], ['no', 'Skip']] }
    return { ...page, title: 'Setting up this computer', gist: 'This happens once. Next time the app opens right away.', note: `Keep the ${os === 'windows' ? 'black' : 'terminal'} window open. It runs the app.` }
  }

  return {
    read(line) { const [word, ...values] = line.replace(/^\uFEFF|\r$/g, '').split('\t'); if (Object.hasOwn(words, word)) words[word](...values) },
    view,
    accepts: answer => failed ? answer === 'retry' : question ? ['yes', 'no'].includes(answer) : false,
    get failed() { return !!failed || !!question },
  }
}
