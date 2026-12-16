import { useForm } from 'react-hook-form';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { login } from '../store/authSlice.js';
import { Logo } from '../components/AppShell.jsx';
import { Field, Spinner } from '../components/ui.jsx';

export default function Login() {
  const { register, handleSubmit, formState: { errors } } = useForm();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { status, error } = useSelector((s) => s.auth);

  const onSubmit = async (data) => {
    const res = await dispatch(login(data));
    if (login.fulfilled.match(res)) navigate(location.state?.from || '/app', { replace: true });
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card-surface w-full max-w-md p-8">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <h1 className="text-center text-2xl font-bold">Welcome back</h1>
        <p className="mb-6 text-center text-sm text-base-content/60">Log in to your local ClipForge workspace</p>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3" noValidate>
          <Field label="Email" error={errors.email?.message}>
            <input type="email" className="input input-bordered w-full" autoComplete="email" {...register('email', { required: 'Email is required' })} />
          </Field>
          <Field label="Password" error={errors.password?.message}>
            <input type="password" className="input input-bordered w-full" autoComplete="current-password" {...register('password', { required: 'Password is required' })} />
          </Field>
          {error && <div className="alert alert-error py-2 text-sm">{error}</div>}
          <button className="btn btn-primary w-full" disabled={status === 'loading'}>{status === 'loading' ? <Spinner /> : 'Log in'}</button>
        </form>
        <p className="mt-4 text-center text-sm text-base-content/60">No account? <Link to="/register" className="link link-primary">Create one</Link></p>
      </div>
    </div>
  );
}
