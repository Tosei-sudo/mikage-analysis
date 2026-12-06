import "./styles.css";
import { S } from "./core/data.js";
import { start } from "./ui/ui.js";

start();

// テスト（Playwright）から中を見るため
(window as unknown as { __analysis: unknown }).__analysis = { S };
