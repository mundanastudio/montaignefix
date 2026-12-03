import { useNavigate } from "react-router-dom"
import { Button } from "../../components/ui/Button"
import { Card } from "../../components/ui/Card"
import styles from "./Colegio.module.css"

/** /colegio: página que se reparte. Sin enlace desde la portada. */
export function ColegioHome() {
  const navigate = useNavigate()
  return (
    <div className={`${styles.page} ${styles.pageWide}`}>
      <header className={styles.intro}>
        <h1>Colegio</h1>
        <p className={styles.lead}>Autorizaciones de salida, circulares para limpieza y peticiones de material.</p>
      </header>
      <div className={styles.columns}>
        <Card title="Autorizaciones de salida">
          <div className={styles.menu}>
            <Button size="lg" fullWidth onClick={() => navigate("/colegio/nueva")}>
              Añadir autorización
            </Button>
            <Button size="lg" fullWidth variant="secondary" onClick={() => navigate("/colegio/autorizaciones")}>
              Consultar autorizaciones
            </Button>
          </div>
          <p className={styles.muted}>Para entrar te enviaremos un código a tu correo.</p>
        </Card>
        <Card title="Circulares">
          <div className={styles.menu}>
            <Button size="lg" fullWidth variant="secondary" onClick={() => navigate("/colegio/circulares")}>
              Circulares
            </Button>
          </div>
        </Card>
        <Card title="Materiales">
          <div className={styles.menu}>
            <Button size="lg" fullWidth variant="secondary" onClick={() => navigate("/colegio/materiales")}>
              Añadir material
            </Button>
          </div>
        </Card>
      </div>
    </div>
  )
}
