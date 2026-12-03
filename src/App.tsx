import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AppLayout } from "./components/layout/AppLayout";
import { AdminShell } from "./pages/admin/AdminShell";
import { NewTicket } from "./pages/admin/NewTicket"
import { ShoppingList } from "./pages/admin/ShoppingList";
import { TicketDetail } from "./pages/admin/TicketDetail";
import { TicketList } from "./pages/admin/TicketList";
import { Placeholder } from "./pages/Placeholder";
import { RequestForm } from "./pages/RequestForm";
import { StyleGuide } from "./pages/StyleGuide"
import { AuthorizationListPage, AuthorizationNewPage } from "./pages/colegio/Authorizations"
import { CircularCreatePage, CircularListPage, CircularsHome } from "./pages/colegio/Circulars"
import { ColegioHome } from "./pages/colegio/ColegioHome"
import { MaterialsPage } from "./pages/colegio/Materials";
import { TeamList } from "./pages/team/TeamList";
import { TeamShell } from "./pages/team/TeamShell";
import { TeamTicket } from "./pages/team/TeamTicket";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<RequestForm />} />
          <Route path="gestion" element={<AdminShell />}>
            <Route index element={<TicketList />} />
            <Route path="compra" element={<ShoppingList />} />
            <Route path="nuevo" element={<NewTicket />} />
            <Route path=":code" element={<TicketDetail />} />
          </Route>
          <Route path="equipo" element={<TeamShell />}>
            <Route index element={<TeamList />} />
            <Route path=":code" element={<TeamTicket />} />
          </Route>
          <Route path="colegio">
            <Route index element={<ColegioHome />} />
            <Route path="nueva" element={<AuthorizationNewPage />} />
            <Route path="autorizaciones" element={<AuthorizationListPage />} />
            <Route path="circulares" element={<CircularsHome />} />
            <Route path="circulares/crear" element={<CircularCreatePage />} />
            <Route path="circulares/consultar" element={<CircularListPage />} />
            <Route path="materiales" element={<MaterialsPage />} />
          </Route>
          <Route path="muestra" element={<StyleGuide />} />
          <Route path="*" element={<Placeholder title="Página no encontrada" />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
