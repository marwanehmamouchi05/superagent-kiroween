const el = (id) => document.getElementById(id);

export function wireCreator({ action, button, report, text }) {
  const form = el('creator-form');
  const preview = el('creator-preview');
  const reviewForm = el('creator-review-form');
  const result = el('creator-result');
  const request = () => Object.fromEntries(new FormData(form));

  form.addEventListener('input', () => {
    preview.hidden = true;
    preview.replaceChildren();
  });

  el('creator-setup').addEventListener('click', async ({ currentTarget }) => {
    currentTarget.disabled = true;
    try {
      const model = request().model.trim();
      const enabled = await action('creator-setup', model ? { model } : {});
      if (enabled) report('Creator approved on this Station.');
    } finally {
      currentTarget.disabled = false;
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = request();
    const submit = event.submitter;
    preview.hidden = true;
    preview.replaceChildren();
    let cases;
    try { cases = JSON.parse(data.cases); }
    catch { return report('Enter the independent cases as a JSON array.', true); }
    if (submit) submit.disabled = true;
    let answer;
    try {
      answer = await action('creator-preview', {
        goal: data.goal, id: data.id, version: data.version, cases,
        ...(data.kind ? { kind: data.kind } : {}), ...(data.profile ? { profile: data.profile } : {}),
        ...(data.model.trim() ? { model: data.model.trim() } : {}), ...(data.skill.trim() ? { skill: data.skill.trim() } : {}),
        protected: data.protected === 'on',
      }, { quiet: true });
    } finally {
      if (submit) submit.disabled = false;
    }
    if (!answer || JSON.stringify(data) !== JSON.stringify(request())) return;
    preview.hidden = false;
    if (answer.state !== 'review') {
      preview.append(text('p', answer.question ?? answer.reason));
      return;
    }
    preview.append(text('h3', answer.selected.method), text('p', answer.selected.rationale),
      text('p', answer.mode === 'model' ? 'One approved model call to ' + answer.model : 'Model-free authoring'),
      text('p', 'Checks ' + answer.access.approvedTests + ' examples with the Creator workbench. The child requests no native commands.'));
    if (answer.access.stations?.length) preview.append(text('p', answer.access.stations.map(({ name }) => name).join(', ') + ' can run this build.'));
    if (answer.eligible.length > 1) {
      const list = text('ul', '');
      for (const profile of answer.eligible) {
        const fit = answer.fits.find((row) => row.profile === profile.id);
        const score = fit ? fit.matched + '/' + fit.cases + ' examples matched. ' : '';
        list.append(text('li', profile.method + ' · ' + score + profile.rationale));
      }
      preview.append(list);
    }
    const launch = button('Approve and build', async () => {
      launch.disabled = true;
      const queued = await action('creator-launch', { preview: answer.preview }, { quiet: true });
      if (!queued) { launch.disabled = false; return; }
      reviewForm.elements.id.value = queued.id;
      result.hidden = false;
      result.replaceChildren(text('p', 'Creator build queued.'), text('code', queued.id));
      report('Creator build queued.');
    });
    preview.append(launch);
  });

  reviewForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = reviewForm.elements.id.value.trim();
    result.replaceChildren();
    const status = await action('creator-status', { id }, { quiet: true });
    if (!status || id !== reviewForm.elements.id.value.trim()) return;
    result.hidden = false;
    if (status.state !== 'completed') {
      result.append(text('p', status.error?.message ?? 'Build status · ' + status.state), text('code', id));
      return;
    }
    const review = await action('creator-review', { id }, { quiet: true });
    if (!review || id !== reviewForm.elements.id.value.trim()) return;
    result.append(text('h3', review.ref.id + ' · ' + review.ref.version),
      text('p', review.profile.id + ' · Signed build verified'), text('code', review.artifact));
    const details = text('details', '');
    details.append(text('summary', 'Inspect generated source and permissions'),
      text('pre', JSON.stringify(review.package.payload.manifest, null, 2)), text('pre', review.package.payload.source));
    result.append(details);
    const install = button('Approve and install on this Station', async () => {
      install.disabled = true;
      const approved = await action('creator-install', { id, artifact: review.artifact }, { quiet: true });
      if (!approved) { install.disabled = false; return; }
      result.append(text('p', 'Package installed with its local run approval.'), text('code', approved.ref.digest));
    });
    result.append(install);
  });
}
