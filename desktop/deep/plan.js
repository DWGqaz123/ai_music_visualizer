// Where each of a tier's jobs runs (pure; DESIGN.md "本机模型"). Each job on its own:
//   local   the local models are installed and the job is one they can run (config deep.local.jobs), and it
//           was not sent to MVSEP for this song after a local failure ("Use MVSEP for this song")
//   mvsep   otherwise, with an MVSEP key
//   skip    no key: the optional jobs only MVSEP runs (the gender split of a duet) are left out
// A job that needs MVSEP without a key (the high-quality models; anything without local models) makes the
// analysis ask for a key (needsKey).
// Credits: about 1 per minute of audio per MVSEP job (the standard models; analysis/deep.py does the same).

export function planRunners(jobs, { localJobs = {}, installed = false, hasKey = false, forceMvsep = [] }) {
  const runners = {};
  const missingKey = [];
  for (const j of jobs) {
    if (installed && localJobs[j.name] && !forceMvsep.includes(j.name)) runners[j.name] = 'local';
    else if (hasKey) runners[j.name] = 'mvsep';
    else if (j.when === 'duet') runners[j.name] = 'skip';
    else {
      runners[j.name] = 'mvsep';
      missingKey.push(j.name);
    }
  }
  return { runners, needsKey: missingKey.length > 0, missingKey };
}

// the credits of the jobs that run (names) on MVSEP
export const creditsFor = (runners, ran, minutes) => Math.round(ran.filter((n) => runners[n] === 'mvsep').length * minutes * 10) / 10;

// before a song is analysed (the Deep panel): which jobs would run where, counting every conditional job
// except the duet split (only for a duet), and their credits for `minutes` of audio
export function preview(jobs, opts, { minutes = 4, duet = false } = {}) {
  const { runners, needsKey, missingKey } = planRunners(jobs, opts);
  const runs = jobs.filter((j) => j.when !== 'duet' || duet).map((j) => j.name);
  const by = (r) => runs.filter((n) => runners[n] === r);
  return { local: by('local'), mvsep: by('mvsep'), skipped: jobs.map((j) => j.name).filter((n) => runners[n] === 'skip'), credits: creditsFor(runners, runs, minutes), needsKey, missingKey };
}
