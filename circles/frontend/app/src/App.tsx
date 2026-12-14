import { ErrorBoundary, lazy, type ParentComponent } from "solid-js";
import { Navigate, Route, Router } from "@solidjs/router";

import { focusSurvey } from "~/brand";
import { appBase } from "~/config";
import { AppProvider } from "~/state";
import { CircleDetail } from "~/ui/circles/Detail";
import { DirectModeBanner } from "~/ui/components/DirectModeBanner";
import { Footer } from "~/ui/components/Footer";
import { Header } from "~/ui/components/Header";
import { LoadError } from "~/ui/components/LoadError";
import { Explore } from "~/ui/explore";
import { Survey } from "~/ui/screens/Survey";
import { Respond } from "~/ui/respond";
import { Create } from "~/ui/create";
import { Settings } from "~/ui/screens/Settings";
import { LinkSurvey } from "~/ui/screens/LinkSurvey";
import css from "./App.module.css";

// Dev-only reference host for the embeddable `<tessera-respond>` widget.
// Lazily loaded behind the `import.meta.env.DEV` guard below so
// its second copy of the answering UI (and the whole widget bundle) is
// dead-code-eliminated from production builds.
const DevWidgetHost = import.meta.env.DEV
  ? lazy(() => import("~/ui/screens/DevWidgetHost"))
  : undefined;

const Design = lazy(() => import("~/ui/design"));

const Terms = lazy(() => import("~/ui/terms"));

const Moderation = lazy(() => import("~/ui/moderation"));

const Layout: ParentComponent = (props) => (
  <AppProvider>
    <div class={css.shell}>
      <Header />
      <DirectModeBanner />
      <div class={css.content}>
        {/* Last-resort safety net: a screen reading the snapshot accessor while
            it is in error state throws (Solid resource semantics). Without a
            boundary that surfaces as an uncaught rejection; here it becomes a
            recoverable error screen. The header stays outside it so navigation
            survives. */}
        <ErrorBoundary
          fallback={(err, reset) => <LoadError err={err} reset={reset} />}
        >
          {props.children}
        </ErrorBoundary>
      </div>
      <Footer />
    </div>
  </AppProvider>
);

export default function App() {
  const focus = focusSurvey();
  // A focused deployment matches its own survey only; every other address,
  // the list, survey creation, settings and the governance-action link tool
  // included, lands on that survey.
  const only = focus
    ? {
        key: (key: string) =>
          key === focus || decodeURIComponent(key) === focus,
      }
    : {};
  return (
    <Router root={Layout} base={appBase()}>
      {focus ? (
        <Route
          path="*"
          component={() => (
            <Navigate href={`/survey/${encodeURIComponent(focus)}`} />
          )}
        />
      ) : (
        <>
          <Route path="/" component={Explore} />
          <Route path="/create" component={Create} />
        </>
      )}
      <Route path="/survey/:key" component={Survey} matchFilters={only} />
      <Route
        path="/survey/:key/respond"
        component={Respond}
        matchFilters={only}
      />
      <Route
        path="/survey/:key/circle"
        component={CircleDetail}
        matchFilters={only}
      />
      {!focus && <Route path="/survey/:key/link" component={LinkSurvey} />}
      {!focus && <Route path="/settings" component={Settings} />}
      <Route path="/terms" component={Terms} />
      <Route path="/design" component={Design} />
      <Route path="/moderation" component={Moderation} />
      {import.meta.env.DEV && DevWidgetHost && (
        <Route path="/dev/widget/:key" component={DevWidgetHost} />
      )}
    </Router>
  );
}
