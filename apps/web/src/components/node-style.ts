import {
  Braces,
  Database,
  GitBranch,
  Plug,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';

const categories = {
  trigger: { name: 'Trigger', icon: Zap },
  ai: { name: 'AI & agents', icon: Sparkles },
  logic: { name: 'Logic', icon: GitBranch },
  knowledge: { name: 'Knowledge', icon: Database },
  integration: { name: 'Integration', icon: Plug },
  approval: { name: 'Approval', icon: ShieldCheck },
  data: { name: 'Data', icon: Braces },
};

export function nodeStyle(type: string) {
  const tone = type.endsWith('_trigger')
    ? 'trigger'
    : type.includes('approval')
      ? 'approval'
      : /knowledge|rag|document|embedding/.test(type)
        ? 'knowledge'
        : /(^ai_|llm|classif|extract)/.test(type)
          ? 'ai'
          : /condition|loop|merge|delay/.test(type)
            ? 'logic'
            : /http|slack|email|github|postgres/.test(type)
              ? 'integration'
              : 'data';
  return { ...categories[tone], tone };
}
