import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = error?.message || 'An unexpected application error occurred.';
    try {
      const parsed = JSON.parse(readable) as {
        error?: string;
        operationType?: string;
        path?: string | null;
      };
      if (parsed && parsed.error) {
        readable = `Cloud sync error (${parsed.operationType || 'operation'} on ${parsed.path || 'database'}): ${parsed.error}`;
      }
    } catch {
      // plain error message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('SyncBeat ErrorBoundary caught error:', error, info);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#f2efeb] text-[#1a1a1a] flex items-center justify-center p-6">
          <div className="w-full max-w-lg bg-white border-[1.5px] border-[#1a1a1a] shadow-[14px_14px_0_rgba(26,26,26,0.08)] p-8 space-y-5">
            <div className="flex items-center gap-3 text-[#d44d44]">
              <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
              <h1 className="font-display italic text-3xl font-semibold text-[#1a1a1a]">
                Something interrupted playback
              </h1>
            </div>
            <p className="text-sm text-[#1a1a1a]/75 leading-relaxed break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[48px] px-6 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-xs uppercase tracking-[0.15em] font-semibold inline-flex items-center gap-2 transition-colors"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>Reload SyncBeat</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
