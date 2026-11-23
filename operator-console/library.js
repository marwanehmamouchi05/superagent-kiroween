const el = (id) => document.getElementById(id);

export function wireLibrary({ action, button, report, text, enabled }) {
  const page = document.querySelector('[data-page="library"]');
  const form = el('library-import');
  const review = el('library-review');
  let lastPackages;
  let generation = 0;

  function packageRows(packages) {
    return packages.map(({ manifest, ref, publisherPin }) => {
      const row = text('li', '', 'dot-row');
      const details = document.createElement('details');
      details.append(text('summary', 'Package and permissions'), text('pre', JSON.stringify({ ref, publisherPin,
        host: manifest.hosts, operations: Object.keys(manifest.operations), commands: Object.keys(manifest.commands),
        delegates: Object.keys(manifest.delegates) }, null, 2)));
      row.append(text('strong', manifest.title), text('span', `${ref.version} · ${manifest.role}`, 'muted'), details);
      return row;
    });
  }

  async function catalog() {
    if (!enabled || page.hidden) return;
    const result = await action('share-list', {}, { quiet: true });
    if (!result) return;
    el('library-catalog').replaceChildren(...result.entries.map((entry) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', entry.title), text('span', `${entry.version} · ${entry.kind} · ${entry.author}`, 'muted'));
      if (entry.revoked) row.append(text('span', 'Publisher revoked', 'failure'));
      else if (entry.installed) row.append(text('span', 'Installed', 'muted'));
      return row;
    }));
  }

  form.addEventListener('input', () => { generation += 1; review.hidden = true; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const requested = ++generation;
    const file = form.elements.bundle.files[0];
    const publisherPin = form.elements.publisher.value.trim();
    if (!file || file.size > 180 * 1024) return report('Use share-inspect on the CLI for a bundle above 180 KiB.', true);
    let record;
    try { record = JSON.parse(await file.text()); }
    catch { return report('Choose a readable signed bundle JSON file.', true); }
    const inspected = await action('share-inspect', { record, publisherPin });
    if (!inspected || requested !== generation) return;
    const packages = document.createElement('ul');
    packages.className = 'dot-list';
    packages.append(...packageRows(inspected.packages));
    review.replaceChildren(text('h3', `${inspected.title} · ${inspected.version}`),
      text('p', `${inspected.author} · ${inspected.license}`, 'muted'), packages,
      button('Install reviewed bundle', async () => {
        if (requested !== generation) return;
        if (await action('share-install', { record, publisherPin })) {
          review.hidden = true;
          form.reset();
          await catalog();
          report('Bundle installed. Review the Station approvals before launch.');
        }
      }, 'primary'));
    review.hidden = false;
  });
  new MutationObserver(catalog).observe(page, { attributes: true, attributeFilter: ['hidden'] });

  return function setPackages(packages) {
    const next = JSON.stringify(packages);
    if (lastPackages === next) return;
    lastPackages = next;
    el('library-packages').replaceChildren(...packageRows(packages));
  };
}
