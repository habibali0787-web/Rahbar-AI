import { useState } from 'react';
import { BottomNav } from './components/layout/BottomNav';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { OfflineIndicator } from './components/pwa/PWAInstallUI';
import { AuthProvider, useAuth } from './context/AuthContext';
import { api } from './services/api';
import { NavSection } from './types/rahbar';
import { AgentsView } from './views/AgentsView';
import { AiChatView } from './views/AiChatView';
import { AnalyticsView } from './views/AnalyticsView';
import { AuthView } from './views/AuthView';
import { AutomationView } from './views/AutomationView';
import { CalendarView } from './views/CalendarView';
import { CommunicationView } from './views/CommunicationView';
import { ConnectedAppsView } from './views/ConnectedAppsView';
import { CreativeStudioView } from './views/CreativeStudioView';
import { FilesView } from './views/FilesView';
import { HomeDashboard } from './views/HomeDashboard';
import { ProjectsView } from './views/ProjectsView';
import { ResearchView } from './views/ResearchView';
import { SettingsView } from './views/SettingsView';
import { SocialMediaView } from './views/SocialMediaView';

function WorkspaceShell() {
  const { profile, loading } = useAuth();
  const [active, setActive] = useState<NavSection>('home');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [pendingChatPrompt, setPendingChatPrompt] = useState<{
    text: string;
    attachmentIds?: string[];
  } | null>(null);

  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-[#070B14] text-slate-300 flex items-center justify-center text-sm px-4 text-center">
        Initializing RAHBAR AI Operating System...
      </div>
    );
  }

  if (!profile) {
    return <AuthView />;
  }

  const handleNewChat = async () => {
    try {
      const res = await api.createConversation({});
      setSelectedConvId(res.conversation.id);
      setActive('chat');
    } catch {
      setActive('chat');
    }
  };

  const handleOpenChatWithPrompt = (text: string, attachmentIds?: string[]) => {
    setSelectedConvId(null);
    setPendingChatPrompt({ text, attachmentIds });
    setActive('chat');
  };

  const handleOpenConversation = (conversationId: string) => {
    setSelectedConvId(conversationId);
    setActive('chat');
  };

  const handleStartProjectChat = async (projectId: string) => {
    try {
      const res = await api.createConversation({ projectId });
      setSelectedConvId(res.conversation.id);
      setActive('chat');
    } catch {
      setActive('chat');
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#070B14] text-slate-100 flex">
      <Sidebar
        active={active}
        onSelect={setActive}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <OfflineIndicator />
        <TopBar
          active={active}
          onSelect={setActive}
          onNewChat={handleNewChat}
        />

        <main className="flex-1 overflow-y-auto pb-[calc(4.25rem+env(safe-area-inset-bottom))] lg:pb-6">
          {active === 'home' && (
            <HomeDashboard
              onNavigate={setActive}
              onOpenChatWithPrompt={handleOpenChatWithPrompt}
              onOpenConversation={handleOpenConversation}
            />
          )}
          {active === 'chat' && (
            <AiChatView
              initialConversationId={selectedConvId}
              initialPrompt={pendingChatPrompt}
              onConsumeInitialPrompt={() => setPendingChatPrompt(null)}
            />
          )}
          {active === 'agents' && <AgentsView />}
          {active === 'automation' && <AutomationView />}
          {active === 'research' && <ResearchView />}
          {active === 'creative' && <CreativeStudioView />}
          {active === 'social' && <SocialMediaView />}
          {active === 'communication' && <CommunicationView />}
          {active === 'projects' && (
            <ProjectsView
              onNavigate={setActive}
              onStartProjectChat={handleStartProjectChat}
            />
          )}
          {active === 'files' && <FilesView />}
          {active === 'calendar' && <CalendarView />}
          {active === 'analytics' && <AnalyticsView />}
          {active === 'connected-apps' && <ConnectedAppsView />}
          {active === 'settings' && <SettingsView />}
        </main>
      </div>

      <BottomNav active={active} onSelect={setActive} />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
