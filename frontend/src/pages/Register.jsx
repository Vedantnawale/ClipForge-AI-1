import { useForm } from 'react-hook-form';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useNavigate } from 'react-router-dom';
import { register as registerThunk } from '../store/authSlice.js';
import { Logo } from '../components/AppShell.jsx';
import { Field, Spinner } from '../components/ui.jsx';

export default function Register() {
  const { register, handleSubmit, formState: { errors } } = useForm();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { status, error } = useSelector((s) => s.auth);

  const onSubmit = async (data) => {
    const res = await dispatch(registerThunk(data));
    if (registerThunk.fulfilled.match(res)) navigate('/app', { replace: true });
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card-surface w-full max-w-md p-8">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <h1 className="text-center text-2xl font-bold">Create your account</h1>
        <p className="mb-6 text-center text-sm text-base-content/60">Accounts are stored in your local MongoDB</p>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3" noValidate>
          <Field label="Display name" error={errors.displayName?.message}>
            <input className="input input-bordered w-full" autoComplete="name" {...register('displayName', { required: 'Name is required', maxLength: { value: 80, message: 'Too long' } })} />
          </Field>
          <Field label="Email" error={errors.email?.message}>
            <input type="email" className="input input-bordered w-full" autoComplete="email" {...register('email', { required: 'Email is required', pattern: { value: /.+@.+\..+/, message: 'Enter a valid email' } })} />
          </Field>
          <Field label="Password" hint="At least 8 characters" error={errors.password?.message}>
            <input type="password" className="input input-bordered w-full" autoComplete="new-password" {...register('password', { required: 'Password is required', minLength: { value: 8, message: 'Use at least 8 characters' } })} />
          </Field>
          {error && <div className="alert alert-error py-2 text-sm">{error}</div>}
          <button className="btn btn-primary w-full" disabled={status === 'loading'}>{status === 'loading' ? <Spinner /> : 'Create account'}</button>
        </form>
        <p className="mt-4 text-center text-sm text-base-content/60">Already registered? <Link to="/login" className="link link-primary">Log in</Link></p>
      </div>
    </div>
  );
}
