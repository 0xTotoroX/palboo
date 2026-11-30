/* [INPUT]: Real panel or standalone Chat runtime and its native reply action row in isolated Chromium.
 * [OUTPUT]: Shared speaker ownership checks during wrapping, separation and recombination of keyed turns.
 * [POS]: Browser fixture for workbench-outline and chat-outline. */
import assert from 'node:assert/strict';

export const wrappedSpeakerCase = 'wrapped speaker labels expose only separable reply outlines';

export async function checkWrappedSpeakers(page, outlineRows) {
  const variants = [];
  for (const depth of [0, 1, 3])
    for (const group of [false, true])
      for (const nestedUser of [false, true])
        for (const userFirst of [false, true])
          variants.push({
            key: `d${depth}-g${+group}-u${+nestedUser}-f${+userFirst}`,
            depth,
            group,
            nestedUser,
            userFirst,
          });

  await page.locator('.ProseMirror').evaluate((editor) => {
    editor.textContent = 'Existing draft';
  });
  await page.evaluate((variants) => {
    const root = document.querySelector('.thread-scroll-container');
    const actions = root.querySelector('.assistant-actions, .native-actions').cloneNode(true);
    actions.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
    actions.classList.add('turn-action-controls');
    root.removeAttribute('data-thread-id');
    const marker = document.createElement('div');
    marker.dataset.aboveComposerConversationId = 'wrapped-speakers';
    root.replaceChildren(marker);
    for (const { key, depth, group, nestedUser, userFirst } of variants) {
      const turn = document.createElement('section');
      turn.dataset.contentSearchTurnKey = key;
      let shared = turn;
      for (let i = 0; i < depth; i++) shared = shared.appendChild(document.createElement('div'));
      shared.classList.toggle('group', group);
      const question =
        '<h4 class="sr-only" data-conversation-role="user">You said</h4><h2>User heading</h2>';
      const user = nestedUser ? `<div class="items-end">${question}</div>` : question;
      const assistant = `<h4 class="sr-only" data-conversation-role="assistant">ChatGPT said</h4><div class="markdown"><h2>Answer ${key}</h2><p>Synthetic reply content.</p></div>`;
      shared.innerHTML = userFirst ? user + assistant : assistant + user;
      turn.append(actions.cloneNode(true));
      root.append(turn);
    }
    // These independent nested turns also witness that reconciliation has run.
    const control = (key) => {
      const turn = document.createElement('section');
      turn.dataset.contentSearchTurnKey = key;
      turn.innerHTML = `<article><h4 data-conversation-role="assistant">Assistant</h4><div class="markdown"><h2>Answer ${key}</h2><p>Synthetic control response.</p></div></article>`;
      turn.firstElementChild.append(actions.cloneNode(true));
      return turn;
    };
    const outer = control('outer-control');
    const inner = control('inner-control');
    inner.insertAdjacentHTML(
      'afterbegin',
      '<div><h4 data-conversation-role="user">User</h4><h2>Inner question</h2></div>',
    );
    const wrapper = document.createElement('div');
    wrapper.append(outer.firstElementChild, inner);
    outer.append(wrapper);
    root.append(outer);
  }, variants);

  const buttons = page.locator('[data-palboo-outline-reply]');
  const read = async () => {
    await page.evaluate(() => window.__companionFloatingPanel?.scan());
    await page.clock.runFor(500);
    return buttons.evaluateAll((nodes) => nodes.map((n) => n.dataset.palbooOutlineReply).sort());
  };
  const controls = ['inner-control', 'outer-control'];
  const before = await read();
  assert.deepEqual(before, controls, 'mixed speaker containers must have no reply button');

  await page.evaluate(() => {
    for (const label of document.querySelectorAll(
      'h4.sr-only[data-conversation-role="assistant"]',
    )) {
      const body = label.nextElementSibling;
      const answer = document.createElement('article');
      label.before(answer);
      answer.append(label, body);
    }
  });
  assert.deepEqual(await read(), [...controls, ...variants.map((v) => v.key)].sort());
  for (const key of [...variants.map((variant) => variant.key), ...controls]) {
    await page.locator(`[data-palboo-outline-reply="${key}"]`).evaluate((button) => button.click());
    await outlineRows
      .and(page.getByRole('button', { name: `Answer ${key}`, exact: true }))
      .waitFor();
    assert.deepEqual(
      await outlineRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label'))),
      [`Answer ${key}`],
    );
  }

  await page.evaluate(() => {
    for (const label of document.querySelectorAll(
      'article > h4.sr-only[data-conversation-role="assistant"]',
    )) {
      const answer = label.parentElement;
      answer.replaceWith(...answer.childNodes);
    }
  });
  assert.deepEqual(await read(), controls, 'recombining speakers must remove stale reply controls');
  assert.equal(await page.locator('.ProseMirror').textContent(), 'Existing draft');
}

export const nestedSpeakerCase = 'nested reply text and outline anchors stay with their own turn';

export async function checkNestedSpeakers(page, outlineRows) {
  await page.evaluate(() => {
    document.querySelector('.ProseMirror').textContent = 'Existing draft';
    const root = document.querySelector('.thread-scroll-container');
    const actions = root.querySelector('.assistant-actions, .native-actions').cloneNode(true);
    actions.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
    actions.classList.add('turn-action-controls');
    root.innerHTML = '<div data-above-composer-conversation-id="nested-speakers"></div>';
    root.removeAttribute('data-thread-id');
    let parent = root;
    for (const key of ['outer', 'inner']) {
      const turn = document.createElement('section');
      turn.dataset.contentSearchTurnKey = key;
      turn.innerHTML = `<article class="group"><h4 data-conversation-role="assistant">Assistant</h4><div class="markdown"><h2 data-content-search-turn-key="${key}">Answer ${key}</h2><p>Synthetic ${key} body.</p></div></article>`;
      turn.firstElementChild.append(actions.cloneNode(true));
      parent.append(turn);
      parent = turn.querySelector('.markdown');
    }
    window.__companionFloatingPanel?.scan();
  });
  await page.clock.runFor(500);
  const buttons = page.locator('[data-palboo-outline-reply]');
  const positions = await buttons.evaluateAll((buttons) =>
    buttons
      .map((button) => [
        button.dataset.palbooOutlineReply,
        button.closest('section').dataset.contentSearchTurnKey,
      ])
      .sort(),
  );
  const select = async (key) => {
    await page.locator(`[data-palboo-outline-reply="${key}"]`).evaluate((button) => button.click());
    await page.clock.runFor(250);
    return outlineRows.evaluateAll((rows) =>
      rows.map((row) => ({
        title: row.getAttribute('aria-label'),
        id: row.getAttribute('data-outline-id'),
      })),
    );
  };
  const before = await select('outer');
  await page.locator('h2[data-content-search-turn-key="inner"]').evaluate((node) => {
    node.textContent = 'Edited inner heading';
  });
  const after = await select('outer');
  const inner = await select('inner');
  assert.deepEqual(
    {
      positions,
      outerTitles: before.map((r) => r.title),
      outerUnchanged: JSON.stringify(before) === JSON.stringify(after),
      innerTitles: inner.map((r) => r.title),
    },
    {
      positions: [
        ['inner', 'inner'],
        ['outer', 'outer'],
      ],
      outerTitles: ['Answer outer'],
      outerUnchanged: true,
      innerTitles: ['Edited inner heading'],
    },
  );
  const outerBody = page.locator(
    'section[data-content-search-turn-key="outer"] > article > .markdown',
  );
  const observations = [];
  for (const mark of [null, 'outer', 'local-fragment']) {
    // A marker may cover just the paragraph, the heading, or also the complete inner turn.
    await outerBody.evaluate((body, key) => {
      body.removeAttribute('data-content-search-turn-key');
      body.querySelector('h2').removeAttribute('data-content-search-turn-key');
      const p = body.querySelector('p');
      if (key === null) p.removeAttribute('data-content-search-turn-key');
      else p.dataset.contentSearchTurnKey = key;
      p.textContent = 'Synthetic outer body.';
    }, mark);
    const paragraph = await select('outer');
    await outerBody.locator(':scope > p').evaluate((p) => {
      p.textContent = 'Edited outer body.';
    });
    const edited = await select('outer');
    const result = {
      mark,
      paragraphIncluded: paragraph[0]?.id === before[0].id,
      paragraphEditDetected: !!edited[0] && edited[0].id !== paragraph[0]?.id,
    };
    for (const target of ['h2', 'wrapper']) {
      await outerBody.evaluate(
        (body, { mark, target }) => {
          const node = target === 'wrapper' ? body : body.querySelector(target);
          if (mark === null) node.removeAttribute('data-content-search-turn-key');
          else node.dataset.contentSearchTurnKey = mark;
          body.querySelector('p').textContent = 'Synthetic outer body.';
        },
        { mark, target },
      );
      result[target] = (await select('outer')).map((row) => row.title);
    }
    observations.push(result);
  }
  assert.deepEqual(
    observations,
    [null, 'outer', 'local-fragment'].map((mark) => ({
      mark,
      paragraphIncluded: true,
      paragraphEditDetected: true,
      h2: ['Answer outer'],
      wrapper: ['Answer outer'],
    })),
  );
  assert.deepEqual(await select('inner'), inner);

  // The native controls may also be siblings of the answer body, under their own key.
  await page.evaluate(() => {
    for (const turn of document.querySelectorAll('section[data-content-search-turn-key]')) {
      const row = turn.querySelector(':scope > article > .turn-action-controls');
      row.dataset.contentSearchTurnKey = 'local-controls';
      turn.append(row);
    }
    window.__companionFloatingPanel?.scan();
  });
  await page.clock.runFor(500);
  assert.deepEqual(
    await buttons.evaluateAll((nodes) =>
      nodes
        .map((node) => [
          node.dataset.palbooOutlineReply,
          node.closest('section').dataset.contentSearchTurnKey,
        ])
        .sort(),
    ),
    positions,
  );
  assert.equal(await page.locator('.ProseMirror').textContent(), 'Existing draft');
}
