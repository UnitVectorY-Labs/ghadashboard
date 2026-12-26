htmx.config.allowEval = false;
htmx.config.allowScriptTags = false;
const repository = document.getElementById('repository');
const connection = document.getElementById('connection');
const modal = document.getElementById('run-modal');
const modalContent = document.getElementById('modal-content');
let source;
let selectedRun;
let knownRepositories = [...document.querySelectorAll('[data-repo]')].map(button => button.dataset.repo).filter(Boolean);
let lastHTML;
let lastLaneBodyHTML = new Map();
let pendingJump = null;
let pendingJumpTimer = 0;

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours) return `${hours}h ${minutes}m ${seconds % 60}s`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}
function tick() {
  document.querySelectorAll('time[data-clock]').forEach(clock => {
    const timestamp = Date.parse(clock.dateTime);
    if (!Number.isFinite(timestamp)) return;
    clock.textContent = formatDuration(Date.now() - timestamp) + (clock.dataset.clock === 'ago' ? ' ago' : '');
  });
}
function setStatus(text, state) {
  connection.setAttribute('aria-label', text);
  document.getElementById('connection-tip').textContent = text;
  connection.dataset.state = state;
}
const picker = document.getElementById('repo-picker');
const search = document.getElementById('repo-search');
const options = document.getElementById('repo-options');
function updateOptions() {
  const query = search.value.trim().toLowerCase();
  const repos = [...new Set(['', ...knownRepositories, ...(repository.value ? [repository.value] : [])])];
  options.replaceChildren(...repos.filter(repo => !repo || repo.toLowerCase().includes(query)).map(repo => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.repo = repo;
    button.textContent = repo || 'All repositories';
    button.setAttribute('aria-pressed', String(repo === repository.value));
    return button;
  }));
  document.getElementById('repo-empty').hidden = !query || repos.some(repo => repo && repo.toLowerCase().includes(query));
}
search.addEventListener('input', updateOptions);
picker.addEventListener('toggle', () => {
  if (picker.open) { search.value = ''; updateOptions(); search.focus(); }
});
options.addEventListener('click', event => {
  const button = event.target.closest('[data-repo]');
  if (!button) return;
  repository.value = button.dataset.repo;
  document.getElementById('repo-picker-label').firstChild.textContent = repository.value || 'All repositories';
  picker.open = false;
  picker.querySelector('summary').focus();
  repository.dispatchEvent(new Event('change'));
});
document.addEventListener('click', event => { if (!picker.contains(event.target)) picker.open = false; });
picker.addEventListener('keydown', event => {
  if (event.key === 'Escape') { picker.open = false; picker.querySelector('summary').focus(); }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const buttons = [...options.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index <= 0 ? buttons.length - 1 : index - 1);
    buttons[next]?.focus();
    event.preventDefault();
  }
});
function refreshModal() {
  if (!modal.open || !selectedRun) return;
  const template = document.getElementById(selectedRun);
  if (!template) return; // Keep open details if the run ages out of its column.
  const previousScroll = modalContent.scrollTop;
  modalContent.replaceChildren(template.content.cloneNode(true));
  modalContent.scrollTop = previousScroll;
}
const narrowBoardQuery = window.matchMedia('(max-width: 55.9375rem)');
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let pinFrame = 0;

function syncLaneTabIndex() {
  const narrow = narrowBoardQuery.matches;
  document.querySelectorAll('#board .lane-label .tooltip-anchor').forEach(el => {
    el.tabIndex = narrow ? -1 : 0;
  });
}

function updatePinnedHeaders() {
  pinFrame = 0;
  const headings = [...document.querySelectorAll('#board .lane-heading')];
  if (!headings.length) return;
  if (!narrowBoardQuery.matches) {
    headings.forEach(heading => {
      delete heading.dataset.pin;
      delete heading.dataset.state;
      delete heading.dataset.pinEdge;
      delete heading.dataset.scrolled;
    });
    return;
  }
  const viewportHeight = window.innerHeight;
  const count = headings.length;
  let lastTopIndex = -1;
  let firstBottomIndex = -1;
  const states = headings.map((heading, index) => {
    const laneName = heading.dataset.lane;
    const body = document.querySelector(`#board [data-lane-body="${CSS.escape(laneName)}"]`);
    const h = heading.offsetHeight || 44;
    const step = h - 1;
    const topDock = index * step;
    const bottomDock = viewportHeight - (count - 1 - index) * step - h;
    const bodyRect = body ? body.getBoundingClientRect() : heading.getBoundingClientRect();
    const naturalTop = bodyRect.top - h;
    let pin = 'flow';
    let state = 'flow';
    let scrolled = false;
    if (naturalTop <= topDock + 0.5) {
      pin = 'top';
      lastTopIndex = index;
      state = bodyRect.bottom > topDock + h + 1 ? 'active' : 'passed';
      scrolled = naturalTop < topDock - 24;
    } else if (naturalTop >= bottomDock - 0.5) {
      pin = 'bottom';
      if (firstBottomIndex === -1) firstBottomIndex = index;
      state = 'upcoming';
    }
    return {heading, pin, state, scrolled};
  });
  states.forEach(({heading, pin, state, scrolled}, index) => {
    heading.dataset.pin = pin;
    heading.dataset.state = state;
    if (scrolled) heading.dataset.scrolled = 'true';
    else delete heading.dataset.scrolled;
    if (index === lastTopIndex) heading.dataset.pinEdge = 'top';
    else if (index === firstBottomIndex) heading.dataset.pinEdge = 'bottom';
    else delete heading.dataset.pinEdge;
  });
}

function schedulePinnedUpdate() {
  if (pinFrame) return;
  pinFrame = requestAnimationFrame(updatePinnedHeaders);
}

function clearPendingJump() {
  pendingJump = null;
  if (pendingJumpTimer) {
    clearTimeout(pendingJumpTimer);
    pendingJumpTimer = 0;
  }
}

function laneTargetScrollY(laneName) {
  const headings = [...document.querySelectorAll('#board .lane-heading')];
  const index = headings.findIndex(heading => heading.dataset.lane === laneName);
  if (index < 0) return null;
  const heading = headings[index];
  const body = document.querySelector(`#board [data-lane-body="${CSS.escape(laneName)}"]`);
  if (!body) return null;
  const h = heading.offsetHeight || 44;
  const step = h - 1;
  const bodyDocTop = body.getBoundingClientRect().top + window.scrollY;
  return {
    index,
    targetY: Math.max(0, Math.round(bodyDocTop - (index * step + h))),
  };
}

function jumpToLane(laneName) {
  const info = laneTargetScrollY(laneName);
  if (!info) return;
  let {index, targetY} = info;
  let toTop = false;
  if (index === 0 && Math.abs(window.scrollY - targetY) <= 4 && window.scrollY > 0) {
    targetY = 0;
    toTop = true;
  }
  clearPendingJump();
  if (!reducedMotionQuery.matches) {
    pendingJump = {lane: laneName, toTop};
    pendingJumpTimer = setTimeout(clearPendingJump, 700);
  }
  window.scrollTo({
    top: targetY,
    behavior: reducedMotionQuery.matches ? 'auto' : 'smooth',
  });
}

function captureMobileScrollAnchor() {
  if (!narrowBoardQuery.matches) return null;
  if (pendingJump) return {type: 'jump', lane: pendingJump.lane, toTop: pendingJump.toTop};
  if (window.scrollY <= 1) return null;
  const headings = [...document.querySelectorAll('#board .lane-heading')];
  if (!headings.length) return null;
  const viewportHeight = window.innerHeight;
  const lanes = headings.map((heading, index) => {
    const laneName = heading.dataset.lane;
    const body = document.querySelector(`#board [data-lane-body="${CSS.escape(laneName)}"]`);
    if (!body) return null;
    const h = heading.offsetHeight || 44;
    const step = h - 1;
    const topDock = index * step;
    const contentTop = topDock + h;
    const bodyRect = body.getBoundingClientRect();
    const naturalTop = bodyRect.top - h;
    return {laneName, index, body, bodyRect, topDock, contentTop, naturalTop};
  }).filter(Boolean);
  if (!lanes.length) return null;

  let lastTop = null;
  for (const lane of lanes) {
    if (lane.naturalTop <= lane.topDock + 0.5) lastTop = lane;
  }
  let anchorLane = lastTop;
  if (lastTop && lastTop.bodyRect.bottom <= lastTop.contentTop + 1) {
    const next = lanes[lastTop.index + 1];
    if (next && next.naturalTop < viewportHeight) anchorLane = next;
  }
  if (!anchorLane) anchorLane = lanes[0];

  if (anchorLane.bodyRect.top < anchorLane.contentTop - 24) {
    const cards = [];
    for (const card of anchorLane.body.querySelectorAll('.run-card[data-run]')) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom > anchorLane.contentTop + 1) {
        cards.push({run: card.dataset.run, viewportTop: rect.top});
        if (cards.length >= 5) break;
      }
    }
    if (cards.length) {
      return {
        type: 'cards',
        lane: anchorLane.laneName,
        cards,
        viewportTop: anchorLane.bodyRect.top,
        contentTop: anchorLane.contentTop,
      };
    }
  }
  return {
    type: 'lane',
    lane: anchorLane.laneName,
    viewportTop: anchorLane.bodyRect.top,
    contentTop: anchorLane.contentTop,
  };
}

function restoreMobileScrollAnchor(anchor) {
  if (!anchor || !narrowBoardQuery.matches) return;
  if (anchor.type === 'jump') {
    const targetY = anchor.toTop ? 0 : laneTargetScrollY(anchor.lane)?.targetY;
    if (targetY != null) {
      window.scrollTo({
        top: targetY,
        behavior: reducedMotionQuery.matches ? 'auto' : 'smooth',
      });
    }
    return;
  }
  const body = document.querySelector(`#board [data-lane-body="${CSS.escape(anchor.lane)}"]`);
  if (!body) return;
  if (anchor.type === 'cards') {
    for (const item of anchor.cards) {
      const card = body.querySelector(`[data-run="${CSS.escape(item.run)}"]`);
      if (card) {
        const afterDocTop = card.getBoundingClientRect().top + window.scrollY;
        const targetY = Math.max(0, Math.round(afterDocTop - item.viewportTop));
        if (Math.abs(targetY - window.scrollY) >= 1) {
          window.scrollTo({top: targetY, behavior: 'instant'});
        }
        return;
      }
    }
    const afterDocTop = body.getBoundingClientRect().top + window.scrollY;
    const laneTopY = Math.max(0, Math.round(afterDocTop - anchor.contentTop));
    const laneMaxY = Math.max(laneTopY, Math.round(afterDocTop + body.offsetHeight - anchor.contentTop - 48));
    const targetY = Math.min(laneMaxY, Math.max(0, Math.round(afterDocTop - anchor.viewportTop)));
    if (Math.abs(targetY - window.scrollY) >= 1) {
      window.scrollTo({top: targetY, behavior: 'instant'});
    }
    return;
  }
  const afterDocTop = body.getBoundingClientRect().top + window.scrollY;
  const targetY = Math.max(0, Math.round(afterDocTop - anchor.viewportTop));
  if (Math.abs(targetY - window.scrollY) >= 1) {
    window.scrollTo({top: targetY, behavior: 'instant'});
  }
}

function updateBoard(html) {
  const currentBoard = document.getElementById('board');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const nextBoard = parsed.getElementById('board');
  if (!currentBoard || !nextBoard) {
    lastLaneBodyHTML.clear();
    const scroll = [...document.querySelectorAll('.cards')].map(lane => lane.scrollTop);
    htmx.swap('#board', html, {swapStyle: 'outerHTML', settleDelay: 0});
    document.querySelectorAll('.cards').forEach((lane, index) => { lane.scrollTop = scroll[index] || 0; });
    return;
  }
  const currentLanes = [...currentBoard.querySelectorAll('.lane[data-lane]')];
  const nextLanes = new Map([...nextBoard.querySelectorAll('.lane[data-lane]')].map(lane => [lane.dataset.lane, lane]));
  if (currentLanes.length !== nextLanes.size || currentLanes.some(lane => !nextLanes.has(lane.dataset.lane))) {
    lastLaneBodyHTML.clear();
    const scroll = [...document.querySelectorAll('.cards')].map(lane => lane.scrollTop);
    htmx.swap('#board', html, {swapStyle: 'outerHTML', settleDelay: 0});
    document.querySelectorAll('.cards').forEach((lane, index) => { lane.scrollTop = scroll[index] || 0; });
    return;
  }
  currentBoard.dataset.updated = nextBoard.dataset.updated || '';
  currentLanes.forEach(lane => {
    const name = lane.dataset.lane;
    const nextLane = nextLanes.get(name);
    const currentCount = lane.querySelector('.lane-heading .count');
    const nextCount = nextLane.querySelector('.lane-heading .count');
    if (currentCount && nextCount && currentCount.innerHTML !== nextCount.innerHTML) {
      htmx.swap(currentCount, nextCount.innerHTML, {swapStyle: 'innerHTML', settleDelay: 0});
    }
    const currentBody = lane.querySelector('.lane-body');
    const nextBody = nextLane.querySelector('.lane-body');
    if (currentBody && nextBody) {
      const nextBodyHTML = nextBody.innerHTML;
      if (lastLaneBodyHTML.get(name) !== nextBodyHTML) {
        const cards = currentBody.querySelector('.cards');
        const scrollTop = cards ? cards.scrollTop : 0;
        htmx.swap(currentBody, nextBodyHTML, {swapStyle: 'innerHTML', settleDelay: 0});
        const updatedCards = currentBody.querySelector('.cards');
        if (updatedCards) updatedCards.scrollTop = scrollTop;
        lastLaneBodyHTML.set(name, nextBodyHTML);
      }
    }
  });
  const currentCoverage = currentBoard.querySelector('.coverage');
  const nextCoverage = nextBoard.querySelector('.coverage');
  if (currentCoverage && !nextCoverage) currentCoverage.remove();
  else if (!currentCoverage && nextCoverage) currentBoard.append(document.importNode(nextCoverage, true));
  else if (currentCoverage && nextCoverage && currentCoverage.textContent !== nextCoverage.textContent) {
    currentCoverage.textContent = nextCoverage.textContent;
  }
}

function connect() {
  if (source) source.close();
  setStatus('Connecting', 'connecting');
  lastHTML = null;
  lastLaneBodyHTML.clear();
  const next = new EventSource('/events?' + new URLSearchParams({repo: repository.value}));
  source = next;
  next.onerror = () => { if (source === next) setStatus('Reconnecting', 'offline'); };
  next.addEventListener('unavailable', () => { if (source === next) setStatus('Data unavailable', 'offline'); });
  next.addEventListener('dashboard', event => {
    if (source !== next) return; // A late message from the previous filter is ignored.
    const data = JSON.parse(event.data);
    knownRepositories = data.repositories;
    updateOptions();
    if (data.html !== lastHTML) {
      const anchor = captureMobileScrollAnchor();
      const focusedRun = document.activeElement?.dataset.run;
      const focusedLane = document.activeElement?.dataset.laneJump;
      updateBoard(data.html);
      restoreMobileScrollAnchor(anchor);
      syncLaneTabIndex();
      updatePinnedHeaders();
      if (focusedRun && !modal.open) document.querySelector(`[data-run="${CSS.escape(focusedRun)}"]`)?.focus({preventScroll: true});
      else if (focusedLane && !modal.open) document.querySelector(`[data-lane-jump="${CSS.escape(focusedLane)}"]`)?.focus({preventScroll: true});
      lastHTML = data.html;
      refreshModal();
    }
    setStatus('Live', 'live');
    tick();
  });
}
repository.addEventListener('change', () => {
  const url = new URL(location.href);
  if (repository.value) url.searchParams.set('repo', repository.value);
  else url.searchParams.delete('repo');
  history.replaceState(null, '', url);
  connect();
});
document.querySelector('.toolbar').addEventListener('submit', event => {event.preventDefault(); connect();});
document.body.addEventListener('click', event => {
  const jump = event.target.closest('[data-lane-jump]');
  if (jump) {
    event.preventDefault();
    jumpToLane(jump.dataset.laneJump);
    return;
  }
  const card = event.target.closest('[data-run]');
  if (!card) return;
  const template = document.getElementById(card.dataset.run);
  if (!template) return;
  selectedRun = card.dataset.run;
  modalContent.replaceChildren(template.content.cloneNode(true));
  modal.showModal();
  tick();
});
window.addEventListener('scroll', schedulePinnedUpdate, {passive: true});
window.addEventListener('scrollend', clearPendingJump, {passive: true});
window.addEventListener('touchstart', clearPendingJump, {passive: true});
window.addEventListener('wheel', clearPendingJump, {passive: true});
window.addEventListener('keydown', event => {
  if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) {
    clearPendingJump();
  }
});
window.addEventListener('resize', schedulePinnedUpdate, {passive: true});
narrowBoardQuery.addEventListener('change', () => { syncLaneTabIndex(); updatePinnedHeaders(); });
document.getElementById('close-modal').addEventListener('click', () => modal.close());
modal.addEventListener('click', event => { if (event.target === modal) { const rect = modal.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close(); } });
modal.addEventListener('close', () => {document.querySelector(`[data-run="${CSS.escape(selectedRun || '')}"]`)?.focus({preventScroll:true}); selectedRun = null;});
setInterval(tick, 1000);
tick();
syncLaneTabIndex();
updatePinnedHeaders();
connect();
