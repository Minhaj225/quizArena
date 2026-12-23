import { errorMessage } from '../api/baseQuery';
import { Button } from './Button';

/** In place of something that could not be loaded. */
export function LoadFailed(props: { error: unknown; disabled: boolean; onRetry: () => void }) {
  return (
    <div className="grid justify-items-start gap-4">
      <p role="alert">{errorMessage(props.error)}</p>
      <Button disabled={props.disabled} onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}
