import { useParams } from 'react-router-dom';
import TimelineEditor from '../components/timeline/TimelineEditor.jsx';

/** Timeline page of a project: join clips, insert extra video, add music / sound effects / overlays and transitions. */
export default function Timeline() {
  const { compositionId } = useParams();
  return <TimelineEditor compositionId={compositionId} />;
}
