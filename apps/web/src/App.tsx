import { Route, Routes } from 'react-router';
import { RequireAuth } from './components/RequireAuth';
import { DashboardPage } from './pages/DashboardPage';
import { EditorPage } from './pages/EditorPage';
import { HostPage } from './pages/HostPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { NewQuizPage } from './pages/NewQuizPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PlayPage } from './pages/PlayPage';
import { ProjectorPage } from './pages/ProjectorPage';
import { RegisterPage } from './pages/RegisterPage';
import { ResultsPage } from './pages/ResultsPage';
import { StatusPage } from './pages/StatusPage';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/play/:code?" element={<PlayPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/status" element={<StatusPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/quizzes/new" element={<NewQuizPage />} />
        <Route path="/quizzes/:id/edit" element={<EditorPage />} />
        <Route path="/games/:gameId" element={<ResultsPage />} />
        <Route path="/host/:gameId" element={<HostPage />} />
      </Route>
      <Route element={<RequireAuth bare />}>
        <Route path="/projector/:gameId" element={<ProjectorPage />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
