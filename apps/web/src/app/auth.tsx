import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Workflow } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useNavigate } from 'react-router';
import { z } from 'zod';
import { Button, Problem } from '../components/ui';
import { api, auth, setDemoKey } from '../lib/api';
import { Brand, ThemeSelect } from './workspace';

export default function SignIn({ register = false }: { register?: boolean }) {
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>();
  const [accessKey, setAccessKey] = useState('');
  const schema = z.object({
    email: z.email(),
    password: z
      .string()
      .min(register ? 12 : 1)
      .max(128),
  });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
  });
  if (auth.signedIn()) return <Navigate to="/app" replace />;
  const submit = form.handleSubmit(async (body) => {
    setError(null);
    try {
      setDemoKey(accessKey);
      const tokens = register
        ? await api('/api/v1/auth/register', 'post', { body, public: true })
        : await api('/api/v1/auth/login', 'post', { body, public: true });
      auth.replace(tokens);
      navigate('/app', { replace: true });
    } catch (cause) {
      setError(cause);
    } finally {
      form.resetField('password');
    }
  });
  return (
    <div className="public-frame">
      <header className="public-nav">
        <Brand />
        <div className="actions">
          <ThemeSelect />
          <Link className="button" to={register ? '/login' : '/register'}>
            {register ? 'Sign in' : 'Create account'}
          </Link>
        </div>
      </header>
      <main className="auth">
        <div className="auth-symbol" aria-hidden>
          <Workflow size={28} />
        </div>
        <h1>{register ? 'Create your account' : 'Sign in to AgentFlow'}</h1>
        <p>
          {register
            ? 'Set up a workspace and build your first workflow.'
            : 'Open your workflows, runs and workspace settings.'}
        </p>
        <form className="form panel" onSubmit={submit} noValidate>
          <label>
            Demo access key (if provided)
            <input
              type="password"
              autoComplete="off"
              value={accessKey}
              onChange={(event) => setAccessKey(event.target.value)}
            />
          </label>
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              aria-invalid={!!form.formState.errors.email}
              aria-describedby={
                form.formState.errors.email ? 'email-error' : undefined
              }
              {...form.register('email')}
            />
            {form.formState.errors.email && (
              <small id="email-error" role="alert">
                Enter a valid email address.
              </small>
            )}
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={register ? 'new-password' : 'current-password'}
              aria-invalid={!!form.formState.errors.password}
              aria-describedby={
                form.formState.errors.password ? 'password-error' : undefined
              }
              {...form.register('password')}
            />
            {form.formState.errors.password && (
              <small id="password-error" role="alert">
                {register ? 'Use 12–128 characters.' : 'Enter your password.'}
              </small>
            )}
          </label>
          <Problem error={error} />
          <Button
            variant="primary"
            type="submit"
            disabled={form.formState.isSubmitting}
          >
            {register ? 'Create account' : 'Sign in'}
            <ArrowRight size={16} />
          </Button>
        </form>
        <p className="muted">
          Your session stays in this tab. Reloading requires you to sign in
          again.
        </p>
      </main>
    </div>
  );
}
