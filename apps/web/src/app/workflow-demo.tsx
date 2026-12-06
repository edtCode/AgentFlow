import { Check, Circle, Play, RotateCcw, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Status } from '../components/ui';
import { nodeStyle } from '../components/node-style';

const steps = [
  {
    title: 'Request received',
    type: 'manual_trigger',
    slot: 'trigger',
    detail: 'A synthetic shipping question entered the workflow.',
  },
  {
    title: 'Classify intent',
    type: 'llm',
    slot: 'classify',
    detail: 'The request was classified as a shipping question.',
  },
  {
    title: 'Route by intent',
    type: 'condition',
    slot: 'route',
    detail: 'The shipping branch was selected; general triage was skipped.',
  },
  {
    title: 'Retrieve policy',
    type: 'knowledge_search',
    slot: 'retrieve',
    detail: 'A matching passage was selected from the sample policy.',
  },
  {
    title: 'Draft a reply',
    type: 'ai_agent',
    slot: 'agent',
    detail: 'The agent prepared a reply using the sample passage.',
  },
  {
    title: 'Review reply',
    type: 'human_approval',
    slot: 'approval',
    detail: 'Review the proposed action before the workflow continues.',
  },
  {
    title: 'Send response',
    type: 'email_send',
    slot: 'send',
    detail: 'The simulated integration is processing the approved reply.',
  },
] as const;

const connections = [
  ['M100 50H300', 1],
  ['M300 50H500', 2],
  ['M500 50H700', -1],
  ['M500 50V150', 3],
  ['M500 150H700', 4],
  ['M700 150V250', 5],
  ['M700 250H500', 6],
] as const;
const approval = 5;

export function WorkflowDemo() {
  const [step, setStep] = useState(-1);
  const [approved, setApproved] = useState(false);
  const waiting = step === approval && !approved;
  const complete = step === steps.length;
  const running = step >= 0 && !waiting && !complete;
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setStep(step + 1), 680);
    return () => window.clearTimeout(timer);
  }, [running, step]);

  function start() {
    setApproved(false);
    setStep(0);
  }

  return (
    <section className="demo" id="demo" aria-labelledby="demo-title">
      <header className="demo-header">
        <Workflow size={19} aria-hidden />
        <h2 id="demo-title">Support request routing</h2>
        <span className="demo-label">Simulated demonstration</span>
      </header>
      <div className="demo-body">
        <div className="demo-grid">
          <svg
            className="demo-wires"
            viewBox="0 0 800 300"
            preserveAspectRatio="none"
            aria-hidden
          >
            {connections.map(([path, incoming]) => {
              return (
                <path
                  key={path}
                  d={path}
                  className={
                    incoming === -1
                      ? 'wire-branch'
                      : step === incoming
                        ? 'wire-active'
                        : step > incoming
                          ? 'wire-done'
                          : undefined
                  }
                />
              );
            })}
          </svg>
          {steps.map(({ title, type, slot }, index) => {
            const { tone, name, icon: Icon } = nodeStyle(type);
            const state =
              step > index
                ? 'done'
                : step === index
                  ? waiting
                    ? 'waiting'
                    : 'running'
                  : 'pending';
            const Indicator = state === 'done' ? Check : Circle;
            return (
              <div
                key={slot}
                className="demo-node"
                data-slot={slot}
                data-tone={tone}
                data-state={state}
              >
                <Icon className="category-icon" size={17} aria-hidden />
                <div>
                  <strong>{title}</strong>
                  <small>{name}</small>
                </div>
                <Indicator className="demo-node-state" size={12} aria-hidden />
                <span className="sr-only">{state}</span>
              </div>
            );
          })}
          <div className="demo-node demo-alternate" data-slot="alternate">
            <span>Else → General triage</span>
            <small>{step >= 3 ? 'Skipped' : 'Alternate path'}</small>
          </div>
          <figure className="demo-input">
            <figcaption>Sample request</figcaption>
            <blockquote>“Where can I track my express delivery?”</blockquote>
            <code>event: support.requested</code>
          </figure>
        </div>
        <aside className="demo-inspector" aria-label="Simulated run status">
          <div className="stack" aria-live="polite">
            <Status
              value={
                complete
                  ? 'SUCCEEDED'
                  : waiting
                    ? 'APPROVAL'
                    : running
                      ? 'RUNNING'
                      : 'PENDING'
              }
            />
            <strong>
              {complete
                ? 'Response staged'
                : step < 0
                  ? 'Ready to simulate'
                  : steps[step]?.title}
            </strong>
            <p>
              {complete
                ? 'The simulation is complete. No email was sent.'
                : step < 0
                  ? 'Follow a sample request from classification to a human review.'
                  : steps[step]?.detail}
            </p>
            {waiting && (
              <blockquote>
                “You can track express shipping with the link in your order
                confirmation.”
              </blockquote>
            )}
          </div>
          {waiting ? (
            <Button variant="primary" onClick={() => setApproved(true)}>
              <Check size={15} /> Approve sample reply
            </Button>
          ) : (
            <Button
              variant={running ? 'secondary' : 'primary'}
              onClick={running ? () => setStep(-1) : start}
            >
              {complete || running ? (
                <RotateCcw size={15} />
              ) : (
                <Play size={15} />
              )}
              {running
                ? 'Reset demo'
                : complete
                  ? 'Replay demo'
                  : 'Run simulated workflow'}
            </Button>
          )}
        </aside>
      </div>
      <footer className="demo-footer">
        <span>Manual trigger → Human review → Mock action</span>
        <span>Local simulation · No external calls</span>
      </footer>
    </section>
  );
}
