# Copia integral de Espacio Pádel Manager

Guarda este ZIP en una carpeta privada con sus propias copias de seguridad. Contiene datos personales y fotografías: no lo compartas ni lo subas a una carpeta pública. La copia rápida JSON de la aplicación sigue disponible; no uses «Restaurar esta copia» con este ZIP.

## Contenido

- `codigo-produccion.zip`: fuentes, recursos, dependencias fijadas, migraciones y versión del despliegue. El historial íntegro de Git queda en GitHub y en el respaldo independiente anterior.
- `datos/`: registros JSONL de las 20 tablas, con recuentos y huellas SHA-256 calculadas también en la base de datos. Una única instantánea de lectura del momento de la descarga.
- `esquema/`: columnas, claves, restricciones, índices, funciones, disparadores, RLS, permisos, metadatos de fotos y usuario titular.
- `fotos/`: archivos originales del bucket alumnos, tamaños y huellas verificadas.
- `manifiesto-copia.json`, `SHA256SUMS.txt`: origen, fecha, versión e integridad.
- Herramientas de recuperación y esta guía. El ZIP no incluye contraseñas, sesiones, claves privadas, tokens OAuth ni credenciales temporales. Las conexiones Google se vuelven a autorizar. No duplica los PDF ya archivados en Google Drive ni los eventos externos.

Si falla el ordenador, entra desde otro dispositivo en https://manager.espaciopadel.com e inicia sesión. Este respaldo permite reconstruir la aplicación si falla el alojamiento o la base de datos.

## Recuperar en un entorno NUEVO

No ejecutar nunca la recuperación sobre Manager en funcionamiento. Un técnico debe:

1. Crear un Supabase vacío, con registro público deshabilitado. Crear primero, mediante Auth, una cuenta con el correo del titular de la copia y una contraseña nueva. No se exportan hashes de contraseñas.
2. Descomprimir este ZIP y ejecutar `python3 preparar_restauracion.py`. Verifica las huellas SHA-256 y genera `restaurar_en_supabase_nuevo.sql` y `esquema/politicas_fotos.sql`. Ejecutar el SQL en el administrador del proyecto NUEVO con `ON_ERROR_STOP=1`; se bloquea sobre tablas existentes. Es una transacción, con restricciones y seguridad, y remapea el nuevo UUID del usuario. Mantiene el registro de cierres pero desactiva el cierre automático y excluye las credenciales de Google.
3. Extraer `codigo-produccion.zip` en la carpeta de la app; ejecutar `npm ci`, configurar las variables de entorno nuevas y comprobar `npm test` y `npm run build`. El esquema reconstruido ya representa el estado final: no reaplicar todas las migraciones sobre él sin reconciliar el historial.
4. Restaurar las fotos preservando los nombres. El script `restaurar_fotos.cjs` usa las dependencias de la aplicación (poner `NODE_PATH` en la ruta de su node_modules). Configurar temporalmente `EPM_RECOVERY_SUPABASE_URL` y `EPM_RECOVERY_SERVICE_ROLE_KEY` del destino nuevo, nunca las de producción. Ejecutar `node restaurar_fotos.cjs --confirmar-destino-nuevo`. Comprueba los archivos y no sobrescribe contenido diferente. Revisar el bucket y sus reglas de acceso: el original es público por URL; las políticas de escritura se aplican mediante `esquema/politicas_fotos.sql`. Eliminar la variable administrativa después.
5. Configurar Vercel: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (o ANON_KEY); para Calendar, GOOGLE_CALENDAR_ID, GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY; para Drive, GOOGLE_DRIVE_OAUTH_CLIENT_JSON, GOOGLE_DRIVE_PICKER_API_KEY, GOOGLE_DRIVE_PROJECT_NUMBER; y CRON_SECRET. No guardar secretos en Git ni en el ZIP. Crear nuevos secretos y reautorizar Google cuando sea necesario.
6. Comprobar el inicio de sesión, clases, alumnos, bonos, pagos, fotos, tarifas, informes y saldos en una publicación privada. Antes de activar Calendar y Drive comprobar las referencias y documentos previos, el número FR siguiente y las carpetas para evitar duplicados. Cambiar el dominio solo tras validar todo, con autorización del titular. El cierre se mantiene desactivado hasta que se reconecte y se verifique.

Conviene conservar varias copias integrales y realizar una nueva tras las modificaciones importantes.
