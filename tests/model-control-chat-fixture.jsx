/* [INPUT]: Temporary ChatGPT menu rows in an isolated browser.
 * [OUTPUT]: Committed React picker options, keyed native-style menu, delayed selection and draft.
 * [POS]: Exercised via the real feature view, Rust backend and CDP adapter. */
import { createContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';

const options = [
  { id: 'chat-instant', label: 'Instant' },
  { id: 'chat-thinking', label: 'Thinking' },
  { id: 'limited-version', label: 'Locked', isRateLimited: true },
  { id: 'older-thinking', label: 'Thinking' },
];
const params = new URLSearchParams(location.search);
const surface = params.get('modelSurface');
const initialPower = params.get('initialPower') || 'Extended';
const powerLevels = [
  ['Instant', 'none'],
  ['Standard', 'medium'],
  ['Extended', 'high'],
  ['Max', 'max'],
  ['Pro', 'medium'],
];
function powersFor(version) {
  return powerLevels.map(([sliderLabel, reasoningEffort], powerSettingIndex) => ({
    id: reasoningEffort === 'medium' ? version + '/' + sliderLabel : sliderLabel,
    sliderLabel,
    powerSettingIndex,
    reasoningEffort,
    isMaximum: sliderLabel === 'Pro',
  }));
}
function Picker({ modelListConfig, powerSelections, selectedPowerSelection, onCommitPower }) {
  const [preview, setPreview] = useState(null);
  const position =
    preview ??
    selectedPowerSelection.powerSettingIndex ??
    powerSelections.find((row) => row.id === selectedPowerSelection.id)?.powerSettingIndex;
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  function close() {
    setOpen(false);
    setAdvanced(false);
    setPreview(null);
  }
  return (
    <>
      <button
        type="button"
        aria-label="Select ChatGPT model"
        data-selected-reasoning-effort={selectedPowerSelection.reasoningEffort}
        data-selected-power-id={selectedPowerSelection.id}
        aria-haspopup="menu"
        aria-controls="cloud-menu"
        aria-expanded={open}
        onPointerDown={() => setOpen(!open)}
      >
        <span data-model-selection-label>
          {modelListConfig.options.find((row) => row.selected)?.label}
        </span>
      </button>
      {open &&
        createPortal(
          <div
            role="menu"
            data-state="open"
            id="cloud-menu"
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
            }}
          >
            <div data-model-picker-view={advanced ? 'advanced' : 'simple'}>
              {!advanced ? (
                <>
                  <button
                    type="button"
                    data-model-picker-view-toggle
                    onClick={() => setAdvanced(true)}
                  >
                    Models
                  </button>
                  <div
                    data-reasoning-slider
                    role="menuitem"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (['ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key))
                        window.host.powerKeyCount = (window.host.powerKeyCount || 0) + 1;
                      if (event.key === 'Enter' && preview !== null) {
                        onCommitPower(powerSelections[preview]);
                        close();
                        return;
                      }
                      const delta =
                        event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
                      if (!delta) return;
                      const next = powerSelections[position + delta];
                      if (!next || next.isLocked) return;
                      if (surface === 'tab') setPreview(next.powerSettingIndex);
                      else onCommitPower(next);
                    }}
                  >
                    <span aria-hidden={surface === 'tab' || undefined}>
                      {surface === 'tab' && <span hidden role="slider" aria-valuenow={0} />}
                      <span
                        role="slider"
                        aria-valuenow={position}
                        style={{ display: 'inline-block', width: 60, height: 18 }}
                      />
                    </span>
                  </div>
                </>
              ) : (
                modelListConfig.options.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    role="menuitemradio"
                    aria-checked={row.selected}
                    aria-describedby={row.isRateLimited ? 'usage' : undefined}
                    onClick={() => {
                      if (!row.isRateLimited) row.onSelect();
                      close();
                    }}
                  >
                    {row.label}
                  </button>
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
function ChatPickerOwner({ selectedModel, models, onModelChange, power, setPower }) {
  const powers = powersFor(selectedModel.slug);
  const rows = models.map((row) => ({
    ...row,
    selected: row.id === selectedModel.slug,
    onSelect: () => onModelChange(row.id),
  }));
  return (
    <Picker
      modelListConfig={{ options: rows }}
      powerSelections={
        selectedModel.slug !== 'chat-thinking'
          ? powers
          : surface === 'Work'
            ? powers.slice(0, 2)
            : powers
                .filter((row) => row.sliderLabel !== 'Pro')
                .map((row, i) => ({ ...row, isLocked: i === (surface === 'tab' ? 2 : 1) }))
      }
      selectedPowerSelection={
        params.get('powerCommit') === 'keep-id' ? { ...power, powerSettingIndex: undefined } : power
      }
      onCommitPower={setPower}
    />
  );
}
function Chat() {
  const [power, setPower] = useState(() =>
    powersFor('chat-instant').find((row) => row.sliderLabel === initialPower),
  );
  const [slug, select] = useState('chat-instant');
  return (
    <ChatPickerOwner
      selectedModel={{ slug }}
      models={options}
      power={power}
      setPower={setPower}
      onModelChange={(id) => {
        window.host.changes.push({ id });
        setTimeout(() => {
          select(id);
          const resetPower = () => {
            setPower(powersFor(id)[0]);
            window.host.lastPowerReset = id;
          };
          // A host can publish the new catalog one render before its selected power.
          const timing = params.get('powerCommit');
          if (timing === 'split') setTimeout(resetPower, 240);
          else if (timing !== 'stale' && timing !== 'keep-id') resetPower();
        }, 80);
      }}
    />
  );
}
const composer = document.querySelector('[data-codex-composer]');
const form = composer.closest('form');
const pickerScope = surface === 'new' ? composer.closest('.thread-pane') : form;
pickerScope.querySelector('button[data-selected-reasoning-effort]')?.remove();
const owner = document.createElement('div');
if (form.dataset.pickerHeader === 'true') {
  form.closest('section').prepend(owner);
} else form.append(owner);
// A saved native Chat can nest its composer more than 512 React providers deep.
const Scope = createContext(null);
let chat = <Chat />;
if (surface === 'Work') {
  for (let i = 0; i < 640; i++) chat = <Scope.Provider value={null}>{chat}</Scope.Provider>;
}
createRoot(owner).render(chat);
