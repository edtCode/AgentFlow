import { Link } from 'react-router';
import {
  Code2,
  Database,
  Github,
  Globe2,
  Hash,
  Mail,
  Sparkles,
} from 'lucide-react';
import { useWorkspace } from '../app/workspace';
import { Page } from '../components/ui';

const integrations = [
  {
    key: 'github',
    name: 'GitHub',
    icon: Github,
    nodes: 'github · ai_agent named tool',
    detail:
      'Read pull request data and checks or publish an authorized review. Use a fine-grained token with only the repository and pull request/check permissions needed. An operator must allowlist repositories and configure native webhook signing.',
    template: 'github',
  },
  {
    key: 'slack',
    name: 'Slack',
    icon: Hash,
    nodes: 'slack_send',
    detail:
      'Post with a bot token that can write to the selected channel. The bot must have channel access, and an operator must allowlist that channel.',
  },
  {
    key: 'email',
    name: 'Resend email',
    icon: Mail,
    nodes: 'email_send',
    detail:
      'Send using a Resend API key and a verified sender. An operator must allowlist senders and recipients. Provider acceptance does not establish delivery.',
    template: 'support',
  },
  {
    key: 'postgres',
    name: 'External PostgreSQL',
    icon: Database,
    nodes: 'external_postgres',
    detail:
      'Call a named, operator-configured operation over TLS. Use a narrowly scoped database role; writes require explicit operation permission and credentials.',
    template: 'invoice',
  },
  {
    key: 'http',
    name: 'Credentialed HTTP',
    icon: Globe2,
    nodes: 'credentialed_http_get · http_request',
    detail:
      'Fetch from approved public HTTPS hosts. Credentialed GET requires a bearer token and an operator-granted credential/hostname pairing. The generic HTTP node does not accept authorization headers.',
  },
  {
    key: 'openai',
    name: 'OpenAI',
    icon: Sparkles,
    nodes: 'llm · ai_agent · knowledge_search',
    detail:
      'Generate text, structured results, or compatible embeddings. Use a provider key and grant workflows access. Paid models need configured tariffs and an authorized workspace budget.',
  },
  {
    key: 'gemini',
    name: 'Gemini',
    icon: Code2,
    nodes: 'llm · ai_agent',
    detail:
      'Generate text and structured results with a Gemini API key. An operator configures tariffs and the owner configures spending limits before paid execution.',
  },
];
export default function Integrations() {
  const { id, can } = useWorkspace();
  return (
    <Page
      title="Integrations"
      description="Configure credentials and workflow nodes for supported services. Availability depends on server policy."
    >
      <div className="integration-list">
        {integrations.map(
          ({ key, name, icon: Icon, nodes, detail, template }) => (
            <article className="panel integration" key={key}>
              <span className="integration-icon">
                <Icon size={22} aria-hidden />
              </span>
              <div className="stack">
                <div>
                  <h2>{name}</h2>
                  <code>{nodes}</code>
                </div>
                <p className="muted">{detail}</p>
                <div className="actions">
                  {can('ADMIN') && (
                    <Link
                      className="button"
                      to={`/w/${id}/credentials?new=${key}`}
                    >
                      Configure credential
                    </Link>
                  )}
                  <Link
                    className="button"
                    to={`/w/${id}/${template ? `templates?template=${template}` : 'workflows'}`}
                  >
                    {template ? 'Open example' : 'Open workflows'}
                  </Link>
                </div>
              </div>
            </article>
          ),
        )}
      </div>
    </Page>
  );
}
