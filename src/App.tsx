import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Panel from "./Panel";
import Player from "./Player";
import "./App.css";

// Both windows load this page. In a browser, open /?panel to preview the panel.
const isPanel = isTauri()
  ? getCurrentWindow().label === "panel"
  : new URLSearchParams(location.search).has("panel");

export default function App() {
  return isPanel ? <Panel /> : <Player />;
}
