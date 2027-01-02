# kenoby&uppic

La versión aparece junto al título de **Ajustes** y se puede consultar con `python panel.py --version`. El número está en [VERSION](VERSION). El [historial](CHANGELOG.md) resume cada versión numerada.

Panel táctil de 800 × 480 para la Raspberry Pi del taller.

## Probarlo en el ordenador

Requiere Python 3.10 o posterior. En Visual Studio con la carga de trabajo de Python, abre `kenoby-uppic.pyproj` y ejecuta con Ctrl+F5. Desde una terminal, sitúate en esta carpeta y ejecuta:

```sh
python panel.py --demo --open-browser
```

El panel usa el puerto fijo 8080 y abre en http://127.0.0.1:8080. Para comprobar la pantalla de 7 pulgadas, fija 800 × 480 en la vista adaptable de las herramientas del navegador. La demo simula sensores, luces, enchufes, redes Wi-Fi y el apagado.

En **Ajustes**, el botón **Modo Demo · Cambiar a Real** cambia todo el panel con la misma lista de equipos y los mismos espacios. **Demo** simula la búsqueda y las pruebas. **Real** busca en tu red y permite guardar conexiones. Los indicadores superiores abren **Wi-Fi y red** al tocarlos. En la Raspberry Pi muestran el estado de Wi-Fi y Ethernet según NetworkManager.

El panel espera hasta 350 ms por las lecturas de la pantalla principal. Si alguna sigue pendiente, vuelve a consultar al cabo de un segundo. Las lecturas se reutilizan durante siete segundos y se ponen al día después de enviar una orden o editar el equipo.

El historial se recoge en segundo plano y cede el dispositivo cuando hay una petición interactiva esperando. Si un equipo deja de responder, las consultas automáticas se espacian a 15, 30, 60 y hasta 120 segundos. Upic muestra la hora de la última respuesta si hubo una lectura válida. Las tarjetas conservan sus controles y actualizan en pantalla solo los datos que cambian.

## Personalizar la pantalla

En **Ajustes → Apariencia**, elige **Oscuro**, **Claro** o **Personalizado**. Con **Personalizado** puedes usar una foto JPG, PNG o WebP, ajustar su enfoque y cuánto se oscurece, o elegir un fondo que cambia con la hora local. La vista previa muestra también la transparencia de las tarjetas. Pulsa **Guardar apariencia** para aplicar los cambios en ese navegador.

En **Reloj → Tiempo**, busca tu localidad, activa la tarjeta y marca los espacios en los que debe salir. La tarjeta muestra cinco días y, al tocarla, abre la previsión detallada. El modo Real usa [Open-Meteo](https://open-meteo.com/) y el modo Demo usa datos de ejemplo.

En **Ajustes → Ahorro de energía**, elige cuánto tiempo de inactividad debe pasar antes del reposo. Toca la pantalla para despertarla. El apagado físico requiere iniciar Upic en modo quiosco y que Linux exponga un único control de retroiluminación con permiso de escritura para el usuario del quiosco. En otros equipos Upic oscurece el panel. El indicador junto a Wi-Fi y LAN muestra el nivel de batería si el sistema operativo lo informa.

En **Inicio → Ajustes** o con **+**, crea, renombra o borra espacios y marca las tarjetas de cada uno. El navegador conserva estos ajustes. La cuadrícula se adapta hasta ocho tarjetas por página a 800 × 480. Los puntos y el gesto horizontal cambian de página.

En **Ajustes → Sensores**, elige qué lecturas quieres mostrar junto al reloj. Puedes cambiar el origen, el nombre visible y el icono de cada lectura. Si el sensor tiene una tarjeta, **Mostrar tarjeta en** permite elegir sus espacios mientras la lectura sigue en la cabecera. Los sensores definidos en `config.json` necesitan un controlador para estar disponibles en modo Real. Usa un `id` único y estable para conservar la selección aunque cambie el nombre del sensor.

Junto a los espacios, **Ordenar tarjetas** permite moverlas con el asa o con las flechas. Guarda el orden para el espacio seleccionado o pulsa **Cancelar** para salir.

Toca el reloj para abrir **Alarmas**, **Calendario** y **Recordatorios**. Programa alarmas de una sola vez o diarias. En el calendario puedes anotar citas con hora opcional y crear recordatorios para el día seleccionado. Los recordatorios tienen fecha y hora y quedan marcados como avisados cuando Upic muestra el aviso. El navegador guarda los datos. Mantén el panel abierto y, después de recargar, toca la pantalla para habilitar el sonido.

## Control por voz con Upic

1. Conecta el micrófono y abre el panel en Chromium desde `http://127.0.0.1:8080`. En **Ajustes → Voz**, pulsa **Preparar voz local**. En el entorno virtual de Upic se instalan Vosk y Piper si faltan. La descarga inicial guarda los modelos en `.voice-models/` junto a la configuración. En la Pi, usa Raspberry Pi OS de 64 bits.
2. Escribe la frase de activación, por ejemplo «Hola Upic», y pulsa Intro. Concede el permiso para el micrófono y, si hay varias entradas, selecciona la que quieres usar. Repite la frase tres veces siguiendo los avisos. **Probar** comprueba la detección sin ejecutar órdenes.
3. Pulsa **Terminar prueba** y marca **Activar órdenes**. Di la frase elegida, haz una pausa y espera a ver **«Te escucho»**. Tienes cinco segundos para empezar a hablar. Di una sola orden de hasta ocho segundos. Piper lee la respuesta en castellano.

El motor local reconoce órdenes como «Apaga el enchufe de la mesa», «¿Qué temperatura hay en el salón?», «Activa la escena Cine» o «Pon una alarma diaria a las siete de la mañana». Las escenas deben estar habilitadas para voz. Usa el nombre del dispositivo o de la lectura cuando haya varias coincidencias.

En **Asistentes externos**, puedes elegir ChatGPT o Claude para interpretar órdenes adicionales, como las de radio, volumen y calendario. Introduce la clave de su API en esa misma sección o define `OPENAI_API_KEY` o `ANTHROPIC_API_KEY` en el servidor. Las claves guardadas desde Ajustes se almacenan en `.integration-credentials/`. El calendario guarda las citas en el navegador y pide confirmación para borrarlas.

**Privacidad y límites.** El navegador compara el sonido con tres patrones acústicos de tu voz. Guarda esos patrones en este perfil, sin conservar grabaciones. El ruido o una palabra parecida pueden causar errores de detección. La detección no identifica al hablante. Prueba en el entorno habitual y vuelve a calibrar si cambias de micrófono. **Borrar patrón** elimina las muestras y desactiva la escucha.

Vosk transcribe el fragmento en el servidor de Upic. Si eliges un asistente externo y el motor local no reconoce la orden, se envían a ese asistente la transcripción, la fecha y los nombres e identificadores de dispositivos y sensores. Con **Ninguno**, el procesamiento de voz permanece en Upic. Para dejar de escuchar, desmarca la casilla o desconecta el micrófono. Si usas un interruptor USB, comprueba que la entrada desaparece al apagarlo.

### Escuchar al encender la Raspberry Pi

En Raspberry Pi OS con escritorio y Chromium, activa **Desktop Auto Login** para el usuario que ejecutará Upic. Si falta el soporte para entornos virtuales, instala `python3-venv` con APT. Desde la carpeta del proyecto, ejecuta con el usuario del escritorio:

```bash
python3 raspberrypi/install-kiosk.py
```

El instalador reutiliza el entorno virtual desde el que lo ejecutas o prepara `.venv` dentro del proyecto. Instala y comprueba las dependencias de Xiaomi MIoT, Shelly y Tuya antes de registrar el arranque. El arranque del escritorio y el comando de configuración inicial usan ese mismo Python.

Si ya hay otro proceso de Upic usando el puerto, ciérralo antes de ejecutar el comando de configuración inicial. En esa ventana, conecta el micrófono USB, concede el permiso de forma permanente, prepara la voz local, calibra la frase y deja **Activar órdenes** marcado.

Cierra la configuración inicial y reinicia. Upic abre Chromium en pantalla completa con el mismo perfil y recupera la escucha sin pulsar la pantalla. Comprueba que el indicador de voz muestre **Esperando** y que se apague al desconectar el micrófono. Si usas un puerto distinto, pasa `--port` al instalador desde el principio. Chromium guarda el permiso y la calibración por dirección y puerto. El perfil del quiosco es independiente del navegador de uso general.

## Accesos rápidos

En **Ajustes → Accesos rápidos**, cada fila tiene **Probar** y **Editar**. Pulsa **Añadir acceso** para elegir una aplicación de Upic, una página web o un ejecutable local. En la ficha puedes probar el destino antes de guardar, marcar **Mostrar también en la barra inferior** o eliminar un acceso guardado.

Al elegir YouTube, puedes abrirlo en el reproductor de Upic o en su web. La web utiliza la sesión del navegador donde está abierto Upic.

El selector de ejecutables usa el escritorio del equipo. En la Pi necesita un entorno gráfico y el paquete `python3-tk`. La demo ofrece un programa de ejemplo y simula su apertura.

## Historial de sensores y consumo

Toca una lectura de la cabecera para abrir su gráfica. En las fichas de luces y enchufes con medidor puedes elegir qué lectura eléctrica graficar. **24 horas** y **7 días** cambian el periodo en la misma gráfica. La ficha consulta la lectura actual aproximadamente cada 8 segundos mientras está abierta.

En modo Real, Upic guarda las lecturas cada 5 minutos mientras el servidor está activo, aunque el navegador esté cerrado. Conserva 8 días en la base de datos local junto a la configuración. La gráfica semanal agrupa las muestras en medias de 30 minutos. La demo genera datos simulados sin añadirlos al historial real.

## Multimedia

Pulsa **Multimedia** junto a los espacios. En **Ajustes → Espacios y tarjetas** puedes añadir una tarjeta para cada fuente. También puedes crear accesos rápidos desde Inicio. Los accesos anteriores de YouTube y Spotify abren ahora su sección del panel.

- **Radio online** permite escuchar Rock FM, LOS40 Classic, KISS FM y Cadena 100 con un toque. Pulsa **Guardar** para añadir la emisora a tus favoritos. También puedes introducir el enlace directo de otra emisión en un formato compatible con el navegador, por ejemplo MP3.
- **Spotify** admite enlaces de `open.spotify.com` a listas, álbumes, artistas, canciones, episodios y programas. El reproductor oficial puede limitarse a una previsualización. Usa **Abrir en la web** para acceder al servicio completo.
- **YouTube** admite vídeos y listas de reproducción. Si el propietario impide la reproducción integrada, usa **Abrir en la web**. El vídeo se cierra al salir.
- **Amazon Music** abre una ventana independiente de Chromium, Chrome o Edge. Deja el enlace vacío para entrar en `music.amazon.es` o pega un enlace de ese dominio. Si no tienes teclado, desmarca **Pantalla completa** antes de abrir la ventana. Inicia sesión en Amazon. Si el panel no encuentra el navegador, indica su ejecutable en `apps.browser` o utiliza el enlace web.
- **Local y USB** abre el selector de archivos del navegador. Selecciona uno o varios audios de una unidad montada. El panel reproduce la cola en orden y permite cambiar de pista. Los archivos permanecen en el equipo y hay que seleccionarlos de nuevo al recargar la página.

Pulsa **Guardar** para añadir un enlace a **Favoritos**. Puedes darle un nombre o guardar de nuevo el mismo enlace para renombrarlo. El navegador guarda los enlaces en este perfil. Evita guardar direcciones con claves o tokens privados.

La flecha de Multimedia vuelve a la fuente desde un reproductor integrado y al panel desde la pantalla de fuentes. La **X** cierra Multimedia y mantiene la radio y la cola local mientras cambias de espacio. **Parar** detiene el audio. El icono de altavoz de la pantalla principal controla la salida predeterminada en Linux si hay una sesión activa de PipeWire con WirePlumber y `wpctl`. En la demo o sin ese mezclador solo controla la radio y la cola local.

### Spotify Premium opcional

En **Multimedia → Spotify** puedes seguir usando el reproductor por enlace sin configurar nada. **Usar Spotify Premium** abre un reproductor exclusivo para Spotify en la misma pestaña. Al entrar se detiene el audio anterior y se vacía la cola de archivos locales. El reproductor está pensado para uso personal. Consulta las [condiciones de Spotify para desarrolladores](https://developer.spotify.com/personal/documentation/policy).

1. Con tu cuenta Premium, crea una app personal en el [Dashboard de Spotify](https://developer.spotify.com/dashboard). El reproductor utiliza Web API y Web Playback SDK.
2. En **Redirect URIs**, guarda la dirección que muestra el panel. Por defecto es `http://127.0.0.1:8080/spotify/callback`. Si cambias el puerto, copia la dirección que aparece en pantalla. Spotify exige la IP explícita para la redirección local.
3. Copia el **Client ID** público de la app en el panel y pulsa **Conectar con Spotify**. La contraseña se introduce únicamente en Spotify. No pegues el Client Secret ni tokens. Para conectar otra cuenta, autorízala en **User Management** de la app.
4. Toca una lista, pega un enlace de canción, artista, álbum o lista, o selecciona **Kenoby & Uppic** en Spotify Connect. Puedes pausar, cambiar de pista y ajustar el volumen de Spotify. Si el navegador no admite contenido protegido, revisa Widevine o utiliza el reproductor web de Spotify.

El navegador usa [OAuth con PKCE](https://developer.spotify.com/personal/documentation/web-api/concepts/authorization-code-pkce-flow). Pide los permisos del SDK, control de reproducción y lectura de listas privadas. El panel no consulta el correo ni guarda el perfil. El navegador recuerda el Client ID público y guarda temporalmente la solicitud de acceso en la pestaña durante la autorización. Los tokens y las listas quedan en memoria. Al desconectar, recargar o volver al panel se cierra la sesión del reproductor. En un equipo compartido, cierra también la sesión de Spotify en el navegador. Puedes revocar el permiso desde las [aplicaciones de tu cuenta](https://www.spotify.com/account/apps/).

### Probar Multimedia y Voz

Desde la raíz del proyecto, ejecuta las pruebas de Python. La prueba táctil adicional requiere Node.js 20 o posterior, el paquete `playwright` y Chrome. Admite `BROWSER_CHANNEL=msedge` y la variable `PYTHON` para indicar otro ejecutable de Python.

```sh
python -m unittest discover -s tests -v
node --test tests/multimedia.test.cjs tests/spotify.test.cjs tests/upic.test.cjs
```

Las pruebas táctiles arrancan el servidor de demo en puertos libres e interceptan las solicitudes a proveedores externos. Utilizan WAV silenciosos y simulan la autorización, la renovación de tokens, las listas y el SDK de Spotify. La prueba de voz usa un micrófono simulado, señales sintéticas y respuestas simuladas del intérprete. La detección en el taller, la reproducción protegida y el volumen de la Pi requieren una comprobación en el equipo físico.

## Conectar la Raspberry Pi y los dispositivos

Para arrancar siempre en Real, copia `config.example.json` a `config.json`, adapta `devices`, `sensors` y los ejecutables de `apps` y arranca el panel sin `--demo`. También puedes cambiar el modo en Ajustes mientras el panel está abierto. Si quieres permitir **Inicio → Apagar**, arranca en Linux con `--allow-shutdown` desde una sesión local autorizada por el sistema.

- **Yeelight por LAN.** Activa Control LAN en un modelo compatible e instala `yeelight` en el entorno de Python. Desde **Ajustes → Dispositivos**, busca la luz o introduce su IPv4 local y prueba la conexión. El panel guarda la entrada en `config.json`. También puedes configurar manualmente `"driver": "yeelight"` y `"host": "IP_DEL_DISPOSITIVO"`. Si copias el ejemplo, asigna la IP a la entrada `luz-salon` o retira esa entrada de muestra.

- **Xiaomi por IP y token.** Selecciona un Xiaomi detectado o elige **Xiaomi MIoT · IP y token** en el alta manual y pulsa **Buscar IP en la red**. Abre **Cómo conseguir el token miIO** junto al campo de token para ver la ayuda. Si arrancas Upic manualmente, instala `python-miio` en ese Python. En el asistente, introduce el token del equipo y pulsa **Consultar modelo**. El panel busca una propiedad de encendido legible y escribible en la ficha pública del modelo. Si hay varias, elige la que corresponde. Si falta la ficha, SIID y PIID se pueden indicar en **Configuración avanzada**. Las credenciales se guardan en `.integration-credentials` junto a `config.json`. Las entradas que usan `token_env` siguen funcionando.
- **Xiaomi guardado con la conexión anterior.** En **Ajustes → Dispositivos → Editar**, pulsa **Conectar por IP y token**. El asistente conserva el dispositivo y sus espacios cuando guardas la nueva conexión.

- **Shelly local.** Para enchufes y salidas de relé de Shelly Gen2 o posteriores, abre **Ajustes → Dispositivos → Añadir dispositivo → Buscar en la red**. También puedes elegir **Enchufe → Shelly local** e introducir la IPv4. En un equipo con varias salidas, elige la salida en **Configuración avanzada**. Si el Shelly tiene contraseña local, introdúcela en el asistente y pulsa **Probar conexión**. Una vez guardado, abre la tarjeta para ver las mediciones disponibles y las gráficas de **24 horas** o **7 días**. Upic se comunica directamente con el Shelly por la red local. Si arrancas Upic manualmente, instala `requests` y `zeroconf` en ese Python.

- **Energeeks y compatibles con Tuya.** En **Añadir dispositivo → Enchufe**, elige esta conexión para enchufes Wi-Fi que admiten el protocolo local de Tuya. La búsqueda rellena la IP, el identificador y la versión. Introduce la clave local de 16 caracteres y pulsa **Probar conexión**. El asistente enlaza el procedimiento de [TinyTuya](https://github.com/jasonacox/tinytuya#setup-wizard---getting-local-keys) para conseguir la clave con una cuenta autorizada. Upic guarda la clave localmente y usa la red local para el control y las mediciones. Muestra potencia, corriente y tensión cuando el equipo devuelve los canales estándar. Si arrancas Upic manualmente, instala `tinytuya` en ese Python.
- **Cámaras por go2rtc.** Si usas una cámara Xiaomi, comprueba los [modelos compatibles](https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/DEVICES.md) y configura primero la fuente y las credenciales en go2rtc. En **Ajustes → Conexiones compartidas**, guarda una vez la URL base del servidor, por ejemplo `http://127.0.0.1:1984` si se ejecuta en la misma Pi. En **Ajustes → Dispositivos → Añadir dispositivo**, elige **Cámara · go2rtc**, selecciona el servidor y escribe el nombre de la fuente. También puedes usar la URL completa de un visor HTTP(S). Pulsa **Probar visor** y elige un espacio. Al cerrar el directo, el panel descarga el visor. Las cámaras guardadas anteriormente aparecen en la misma lista y conservan sus identificadores y tarjetas.
- **Instalar go2rtc en la Pi.** Desde el escritorio de Raspberry Pi OS, abre **Ajustes → Conexiones compartidas → Servidor de cámaras go2rtc** en modo Real y pulsa **Instalar go2rtc**, o **Actualizar go2rtc** si ya lo tienes y le falta el control de movimiento. Upic verifica las descargas, compila la revisión `cd16dc2` con las dependencias fijadas por go2rtc y registra el arranque con el usuario del escritorio. La primera compilación requiere Internet y puede tardar varios minutos. Conserva la configuración que ya existe y, si el servidor actualizado falla al arrancar, restaura el ejecutable anterior. **Abrir configuración de go2rtc** permite añadir la fuente y **Añadir cámara** guarda o reutiliza la conexión local en Upic. El archivo de configuración y las credenciales viven en `~/.local/share/upic/go2rtc`, fuera del repositorio. Para probar el flujo con un visor ficticio, inicia Upic con `--simulate-go2rtc` y un `--config` de pruebas.
- **Segunda pantalla para cámaras.** Conecta la pantalla a la Pi y actívala en la configuración de pantallas de Raspberry Pi OS. En **Ajustes → Dispositivos**, marca **Activar monitor de cámaras** y abre **Monitor de cámaras**. En la nueva ventana pulsa **Segunda pantalla**. Si Chromium no permite moverla, arrástrala a la otra pantalla y pulsa **Pantalla completa**. Cada cámara se inicia y se detiene desde su propia ficha. Al desactivar el monitor en Ajustes se cierra la ventana abierta desde Upic.
- **Vista previa.** En una tarjeta de go2rtc, pulsa **Vista previa** para abrir una imagen en directo sin audio. Toca la imagen para abrir el visor. Upic libera la vista previa al abrir el directo, cambiar de espacio o dejar la pestaña.
- **Movimiento de la Xiaomi 2K Pro.** El visor muestra cuatro flechas para la fuente `chuangmi.camera.021a04` si go2rtc ofrece la API de movimiento. Cada toque envía un paso. El instalador de la Raspberry Pi incorpora el [parche #2531](https://github.com/AlexxIT/go2rtc/pull/2531) y funciona sin Home Assistant.
- **Wi-Fi y red.** En Ajustes puedes consultar las direcciones IPv4 e IPv6 de cada adaptador y buscar redes con NetworkManager. **Gestionar conexiones** abre el editor del escritorio para Wi-Fi y LAN. El comando predeterminado es `nm-connection-editor` y se puede ajustar en `apps.wifi`.

Los plugins de integración se registran en `integrations/__init__.py`. Cada módulo describe el tipo de tarjeta y los campos de alta y valida sus datos. Los plugins de luces y enchufes exponen `power(config, on=None)`. Un plugin de cámara devuelve el visor que carga el navegador. Los plugins con una conexión compartida declaran sus campos aparte. El panel mantiene el catálogo y usa el mismo asistente para configurar y probar los dispositivos.

**Ajustes → Dispositivos → Añadir dispositivo → Buscar en la red** ejecuta el descubrimiento de los plugins compatibles. Selecciona un resultado y pulsa **Probar conexión** para ver las funciones y las mediciones detectadas antes de guardar. En la ficha, **Sin conexión** indica que el dispositivo no respondió. Si el enchufe responde sin lecturas, la ficha indica que está conectado y que las mediciones no están disponibles. El método opcional `discover(demo)` de cada plugin devuelve resultados con dirección, nombre y modelo. Al editar un dispositivo se conserva su identificador y la tarjeta permanece en los espacios guardados.

En **Añadir dispositivo** también puedes empezar por **Luz**, **Enchufe**, **Cámara**, **Interruptor** o **Puerta de garaje**. Upic filtra los métodos de conexión por el tipo elegido. Para una puerta de garaje, selecciona una entidad `cover` con clase `garage` de tu conexión de Home Assistant. La ficha muestra el estado comunicado por la puerta y pide confirmación al abrir o cerrar.

Una integración declara los tipos de tarjeta que admite y puede añadir otros mediante `CARD_TYPES`. Las fichas con vista `actions` reutilizan el estado, las lecturas y los botones descritos por `card_controls`. Upic comprueba las acciones disponibles antes de llamar a `card_action`.

Upic lee sensores Bluetooth con el adaptador del equipo donde se ejecuta. Son compatibles los relojes Xiaomi LYWSD02 y LYWSD02MMC (`miaomiaoce.sensor_ht.o2`). Instala las dependencias en el mismo Python que ejecuta Upic.

- **Windows 11**. Ejecuta `python -m pip install bleak xiaomi-ble winrt-Windows.Devices.Radios`.
- **Raspberry Pi OS**. Con BlueZ instalado y Bluetooth activado, ejecuta `python -m pip install bleak xiaomi-ble` en el entorno virtual de Upic. Si usas `raspberrypi/install-kiosk.py`, ejecútalo con ese mismo Python para que el arranque automático tenga las dependencias.

En modo Real, abre **Ajustes → Dispositivos → Añadir dispositivo → Sensor Bluetooth**, pulsa **Buscar por Bluetooth**, selecciona el reloj y pulsa **Probar conexión**. Si el reloj cifra sus anuncios, introduce su clave BLE de 32 caracteres en el formulario. La clave se guarda localmente. Las lecturas conservan su historial aunque cambies el nombre visible de la tarjeta. En la Pi, **Buscar y emparejar** abre Blueman para periféricos como auriculares y altavoces.

**Ajustes → Información de la Pi** muestra el monitor de recursos con uso de CPU, RAM, almacenamiento y temperatura. Las lecturas se actualizan cada cuatro segundos mientras la ficha está abierta. Debajo aparecen los componentes detectados y los datos del sistema, como el procesador, la unidad de Upic y los adaptadores. La demo simula estas lecturas.

**Ajustes → Registro** muestra los errores, avisos y eventos del servidor desde el último arranque. Puedes filtrar por nivel y actualizar la lista. Las repeticiones se agrupan con un contador y la hora más reciente. El registro usa mensajes predefinidos y se mantiene en la memoria del servidor local.

### Tapo y Matter

- **Tapo directo.** Instala `python-kasa` en el entorno de Python del panel. Guarda la cuenta TP-Link una vez en **Ajustes → Conexiones compartidas**, o introdúcela al dar de alta un equipo. Tras buscar y seleccionar una luz o un enchufe Tapo en **Dispositivos**, elige la conexión guardada. La compatibilidad depende del modelo y del firmware.
- **Matter sin cuenta TP-Link.** Empareja el equipo con la [integración Matter de Home Assistant](https://www.home-assistant.io/integrations/matter/) con su código QR o numérico. Guarda la URL y un [token de acceso de Home Assistant](https://developers.home-assistant.io/docs/api/rest/) en **Ajustes → Conexiones compartidas**. En **Dispositivos**, elige Matter en el alta manual, selecciona esa conexión, pulsa **Buscar en Home Assistant** y selecciona la entidad. La misma conexión sirve para varias luces y enchufes.

Al tocar la tarjeta se abre la ficha del equipo. Las funciones dependen de lo que expone el modelo a través de su conexión. En Matter, Upic consulta los sensores de potencia, energía acumulada, tensión, corriente y frecuencia de la misma integración. Las fichas muestran lecturas cuando el sensor se puede asociar al equipo y su unidad está identificada. Una regleta con varias salidas que comparten medidor requiere una asociación por toma para atribuir su consumo.
