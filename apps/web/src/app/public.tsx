import { Link } from 'react-router';
import {
  ArrowRight,
  ArrowDown,
  BookOpen,
  Activity,
  Database,
  GitPullRequest,
  Layers3,
  Mail,
  Play,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Reveal } from '../components/motion';
import { Brand, ThemeSelect } from './workspace';
import { WorkflowDemo } from './workflow-demo';

export default function Landing() {
  return (
    <div className="landing">
      <header className="public-nav">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#capabilities">Capabilities</a>
          <a href="#examples">Examples</a>
          <a href="#reliability">Reliability</a>
        </nav>
        <div className="actions">
          <ThemeSelect />
          <Link className="button button-ghost" to="/login">
            Sign in
          </Link>
          <Link className="button button-primary" to="/register">
            Get started <ArrowRight size={15} />
          </Link>
        </div>
      </header>
      <main>
        <section className="hero">
          <div className="hero-copy">
            <h1>
              Build workflows.
              <br />
              <span>Know what ran.</span>
            </h1>
            <p>
              Build AI automations on a visual canvas. Publish a version, follow
              every step, and put a human in control of consequential actions.
            </p>
            <div className="actions">
              <Link className="button button-primary" to="/register">
                Create a workspace <ArrowRight size={16} />
              </Link>
              <a className="button" href="#demo">
                Try the demo <ArrowDown size={15} />
              </a>
            </div>
          </div>
          <WorkflowDemo />
        </section>
        <Reveal>
          <section id="capabilities" className="landing-section">
            <h2>See the workflow behind every outcome.</h2>
            <div className="capabilities">
              <article>
                <Layers3 />
                <h3>Versioned workflows</h3>
                <p>
                  Connect registry-backed nodes in a visual DAG. Validate drafts
                  and publish immutable versions. Each run records the version
                  it used.
                </p>
              </article>
              <article>
                <Sparkles />
                <h3>Agents with bounded tools</h3>
                <p>
                  Configure named tools and limits. Retrieve source passages
                  from a workspace knowledge base and inspect citations.
                </p>
              </article>
              <article>
                <Activity />
                <h3>Execution visibility</h3>
                <p>
                  Follow live node states and inspect outputs, attempts, and
                  persisted events from the run view.
                </p>
              </article>
              <article>
                <ShieldCheck />
                <h3>Approval for exact actions</h3>
                <p>
                  Inspect the proposed action before deciding. Credential
                  versions, workflow grants and workspace permissions are
                  enforced by the API.
                </p>
              </article>
            </div>
          </section>
        </Reveal>
        <Reveal>
          <section id="examples" className="landing-section">
            <h2>Start with a working pattern.</h2>
            <div className="example-list">
              <div>
                <Mail />
                <div>
                  <h3>AI Customer Support Automation</h3>
                  <p>
                    Classify a synthetic request, retrieve context, and review
                    the proposed response.
                  </p>
                </div>
              </div>
              <div>
                <GitPullRequest />
                <div>
                  <h3>AI GitHub Code Review Automation</h3>
                  <p>
                    Process a pull request fixture and approve a proposed check
                    before publication.
                  </p>
                </div>
              </div>
              <div>
                <BookOpen />
                <div>
                  <h3>Intelligent Invoice Processing</h3>
                  <p>
                    Extract structured fields and route exceptions through an
                    approval step.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </Reveal>
        <Reveal>
          <section id="reliability" className="landing-section reliability">
            <div>
              <h2>Built for the moments a run needs attention.</h2>
              <p>
                Independent workers claim durable tasks in PostgreSQL. The run
                view reads persisted snapshots and authenticated events, so the
                execution record is available after the browser disconnects.
              </p>
              <ol className="architecture" aria-label="Execution architecture">
                <li>
                  <Layers3 size={19} /> Published graph
                </li>
                <li>
                  <Database size={19} /> Durable task queue
                </li>
                <li>
                  <Play size={19} /> Independent workers
                </li>
                <li>
                  <Activity size={19} /> Execution events
                </li>
              </ol>
            </div>
            <article className="approval-feature">
              <ShieldCheck size={25} />
              <h3>Review before acting</h3>
              <p>
                Inspect the proposed action, its deadline, and the credential
                reference when available. Workspace roles govern who can decide,
                and the API checks that the decision matches the original
                action.
              </p>
            </article>
          </section>
        </Reveal>
        <section className="landing-section final-cta">
          <h2>Build your first workflow.</h2>
          <p>Start with a blank canvas or import a working example.</p>
          <Link className="button button-primary" to="/app">
            Open AgentFlow <ArrowRight size={16} />
          </Link>
        </section>
      </main>
      <footer>
        <Brand />
        <span className="footer-description">Visual workflow automation</span>
        <a href="https://github.com/edtCode/AgentFlow/blob/main/docs/api-reference.md">
          API documentation
        </a>
        <a href="https://github.com/edtCode/AgentFlow">Source code</a>
      </footer>
    </div>
  );
}
