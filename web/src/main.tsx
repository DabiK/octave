import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App.tsx"

/* Le thème vient de l'hôte (data-theme), sinon du système. */
const root = document.documentElement
const mq = matchMedia("(prefers-color-scheme: dark)")
const apply = () => {
  const t = root.dataset.theme
  root.classList.toggle("dark", t === "dark" || (t !== "light" && mq.matches))
}
apply()
mq.addEventListener("change", apply)
new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme"] })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
