# Control de tarjetas

App web instalable (PWA) para controlar los gastos de tarjetas de crédito a partir de los extractos en PDF de GNB, FPJ, ueno, Continental e Itaú.

## Privacidad

- El PDF se lee **en el propio navegador** con pdf.js. No hay servidor: la app no envía datos a ningún sitio y su política de seguridad (CSP) bloquea conexiones a otros dominios.
- Los datos se guardan solo en el dispositivo (IndexedDB). El celular y la computadora **no se sincronizan**: para pasar los datos, usá **Datos → Exportar respaldo** en uno e **Importar respaldo** en el otro.
- El repositorio contiene solo código y reglas genéricas de comercios. Tus movimientos y reglas personales van en tu archivo de respaldo, que no se sube.
- De cada tarjeta se guardan solo los últimos 4 dígitos.

## Reglas de negocio

1. El mes de un extracto es el de su **fecha de cierre**.
2. Gasto neto = compras + cuotas + adelantos − reintegros. Cada reintegro o descuento va debajo de la compra que compensa (mismo comercio, 0 a 3 días antes, 5–30 %) y toma su categoría.
3. Conciliación: saldo anterior + movimientos = saldo del extracto, con tolerancia de Gs. 1. Si no da, el extracto se guarda marcado **No concilia** y aparece una alerta.
4. Los pagos a la tarjeta (`efectivo/transferencias`) no se listan en movimientos.
5. Movimientos ordenados por monto, de mayor a menor.
6. La variación contra el mes anterior compara solo las tarjetas presentes en ambos meses.
7. Categoría efectiva: edición manual del movimiento → compra vinculada → tipo (pago, costo financiero) → primera regla cuyo texto es el inicio del comercio. Las reglas se aplican a todos los meses.
8. Comprometido del mes siguiente: cuotas pendientes, comercios con regla recurrente y suscripciones.
9. El presupuesto de una tarjeta se compara con el gasto **personal**; lo marcado como negocio no cuenta.
10. Cargar de nuevo una tarjeta para un mes ya cargado reemplaza ese mes, después de avisar.

## Uso

1. **Cargar extractos** → elegí uno o varios PDF (o arrastralos en la computadora). Si el PDF tiene contraseña, la app la pide.
2. Revisá la pantalla de lectura: período, vencimiento, cantidad de movimientos y si concilia. **Guardar**.
3. Tocá una categoría para cambiarla. Con "Aplicar a los comercios que empiezan con" se crea una regla para ese comercio en todos los meses.
4. **Ajustes** en cada tarjeta: presupuesto mensual personal, o borrar el mes de esa tarjeta.
5. **Datos**: respaldo, CSV de movimientos del mes y borrar todo.

## Publicar en GitHub Pages

1. Crear un repositorio y subir el contenido de esta carpeta (sin archivos de respaldo `.json` personales).
2. Settings → Pages → Deploy from branch → `main` / root.
3. Abrir `https://<usuario>.github.io/<repo>/` en Chrome (Android) o Chrome/Edge (PC) e instalar: menú → **Instalar app** / **Agregar a la pantalla principal**.

Después de cambiar archivos, correr `python3 tools/make_sw.py` para actualizar la versión del caché offline.

## Probar en local

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```

## Créditos

pdf.js (Apache-2.0, Mozilla) en `vendor/pdfjs`. Tipografías Bricolage Grotesque, Public Sans y JetBrains Mono (SIL Open Font License) en `fonts/`.
