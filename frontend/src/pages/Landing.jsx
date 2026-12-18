import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { ArrowRight, Captions, Cpu, Languages, Scissors, ShieldCheck, Sparkles } from 'lucide-react';
import { Logo, ThemeToggle } from '../components/AppShell.jsx';

const FEATURES = [
  { icon: Sparkles, title: 'AI highlight selection', text: 'Transcript-driven scoring finds hooks, questions, punchlines and complete thoughts. Local heuristics by default; optional LLM re-ranking.' },
  { icon: Languages, title: 'Hindi · Hinglish · English', text: 'Multilingual, code-switch-aware transcription that keeps the original language. Nothing is translated unless you ask.' },
  { icon: Scissors, title: 'Real clip editor', text: 'Trim, reframe to 9:16 / 16:9 / 1:1 / 4:5, edit captions, style them, mute or adjust audio, then re-render.' },
  { icon: Captions, title: 'Burned-in captions', text: 'Edit the transcript before rendering. Captions are rendered with FFmpeg and libass, Devanagari included.' },
  { icon: Cpu, title: 'Runs on your CPU', text: 'Built for ~8 GB RAM machines without a GPU. Jobs run in the background with honest, stage-based progress.' },
  { icon: ShieldCheck, title: 'Private and watermark-free', text: 'Your videos never leave your machine. Exports never carry a logo or watermark.' },
];

export default function Landing() {
  const user = useSelector((s) => s.auth.user);
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-base-300 bg-base-100/80 backdrop-blur">
        <div className="page flex items-center justify-between gap-2 py-3">
          <Logo />
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <span className="hidden min-[360px]:inline-flex"><ThemeToggle /></span>
            {user ? (
              <Link to="/app" className="btn btn-primary btn-sm">Open dashboard</Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm hidden px-2 min-[430px]:inline-flex sm:px-3">Log in</Link>
                <Link to="/register" className="btn btn-primary btn-sm">Get started</Link>
              </>
            )}
          </div>
        </div>
      </header>

      <section className="page pb-16 pt-12 text-center sm:pt-20">
        <span className="badge badge-outline badge-primary mb-4 h-auto max-w-full whitespace-normal px-3 py-1 leading-snug">Local-first · Open-source models · No paid API required</span>
        <h1 className="mx-auto max-w-3xl text-4xl font-extrabold tracking-tight sm:text-6xl">
          Turn long videos into <span className="gradient-text">short clips</span> that keep the original voice.
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-lg text-base-content/70">
          Upload a 30-minute talk, podcast or tutorial. ClipForge AI transcribes it on your CPU, finds the strongest moments, and renders caption-ready clips in any aspect ratio — in Hindi, Hinglish or English.
        </p>
        <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
          <Link to={user ? '/app/new' : '/register'} className="btn btn-primary btn-lg">Start clipping <ArrowRight size={18} /></Link>
          <a href="#how" className="btn btn-ghost btn-lg">How it works</a>
        </div>
        <p className="mt-4 text-xs text-base-content/50">Processing time depends on video length and your CPU. A 30-minute video typically takes several minutes to transcribe with the small model.</p>
      </section>

      <section className="page grid gap-4 pb-16 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f) => (
          <div key={f.title} className="card-surface p-6">
            <div className="mb-3 inline-flex rounded-lg bg-primary/15 p-2 text-primary"><f.icon size={20} /></div>
            <h3 className="font-semibold">{f.title}</h3>
            <p className="mt-1 text-sm text-base-content/70">{f.text}</p>
          </div>
        ))}
      </section>

      <section id="how" className="page pb-20">
        <h2 className="mb-6 text-center text-2xl font-bold">How it works</h2>
        <ol className="grid gap-4 md:grid-cols-4">
          {['Upload a video file or paste a direct video link', 'Pick language mode, clip length and aspect ratio', 'Transcription → highlight scoring → preview renders', 'Edit captions and framing, export, download'].map((s, i) => (
            <li key={i} className="card-surface p-5">
              <span className="text-3xl font-black text-primary/60">{i + 1}</span>
              <p className="mt-2 text-sm">{s}</p>
            </li>
          ))}
        </ol>
      </section>

      <footer className="border-t border-base-300 py-6 text-center text-xs text-base-content/50">
        ClipForge AI · Only process videos you are authorized to use. Platform pages and DRM-protected content are not supported.
      </footer>
    </div>
  );
}
