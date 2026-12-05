import {
  context,
  propagation,
  SpanStatusCode,
  trace,
  type Attributes,
} from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

export function startTelemetry(service: string) {
  if (!process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return async () => {};
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': service }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ timeoutMillis: 3000 }),
        maxQueueSize: 256,
        maxExportBatchSize: 64,
        exportTimeoutMillis: 3500,
      }),
    ],
  });
  const manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
  return async () => {
    await provider.shutdown();
    manager.disable();
  };
}

export function traceparent() {
  const headers: Record<string, string> = {};
  propagation.inject(context.active(), headers);
  return headers.traceparent ?? null;
}

export function inSpan<T>(
  name: string,
  attributes: Attributes,
  run: () => Promise<T>,
  parent?: string | null,
) {
  const input = parent
    ? propagation.extract(context.active(), { traceparent: parent })
    : context.active();
  return trace
    .getTracer('agentflow')
    .startActiveSpan(name, { attributes }, input, async (span) => {
      try {
        return await run();
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
}
