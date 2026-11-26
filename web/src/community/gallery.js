import './site.css';
import gardenArt from './art/garden-trio.jpg';
import pulseArt from './art/pulse-halo.jpg';
import { templateScene } from '../scene/templates.js';
import { downloadScene } from './files.js';

const templates = [
  { id: 'garden-trio', art: gardenArt, style: 'Floating landscape',
    description: 'A floating island of bass peaks, vocal rings and drum beams.' },
  { id: 'pulse-halo', art: pulseArt, style: 'Abstract',
    description: 'Two luminous rings trace the bass and voice, with flashes on each kick.' },
];

const grid = document.querySelector('#template-grid');
const empty = document.querySelector('#empty-gallery');
const search = document.querySelector('#template-search');

const cards = templates.map(({ id, art, style, description }) => {
  const definition = templateScene(id);
  const { name, author } = definition.meta;
  const card = document.createElement('article');
  card.className = 'template-card';
  card.innerHTML = `
    <a class="card-media" href="./preview.html?scene=${id}">
      <img src="${art}" width="960" height="600" alt="" />
      <span class="preview-bubble" aria-hidden="true">▶</span>
    </a>
    <div class="card-content">
      <div class="card-meta"><span></span><span>${style}</span></div>
      <h3></h3>
      <p>${description}</p>
      <div class="card-actions">
        <a class="button" href="./workbench.html?scene=${id}">Edit template</a>
        <button class="button quiet" type="button">Download</button>
      </div>
    </div>`;
  card.querySelector('h3').textContent = name;
  card.querySelector('.card-meta span').textContent = author;
  card.querySelector('.card-media').setAttribute('aria-label', `Preview ${name}`);
  card.querySelector('button').addEventListener('click', () => downloadScene(definition));
  grid.append(card);
  return { card, keywords: `${name} ${author} ${style} ${description}`.toLowerCase() };
});

search.addEventListener('input', () => {
  const query = search.value.trim().toLowerCase();
  for (const { card, keywords } of cards) card.hidden = !keywords.includes(query);
  empty.hidden = cards.some(({ card }) => !card.hidden);
});
