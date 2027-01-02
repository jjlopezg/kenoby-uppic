# Historial de versiones

## 0.1.16

- **Escenas.** Vista visual con iconos, acciones por equipo y botones **Probar** y **Editar**. El editor permite ajustar el brillo y el color compatibles y mostrar una escena en varios espacios.
- **Tarjetas.** Fondo y sombra uniformes. Cuando hay muchas, la cuadrícula usa tarjetas horizontales con el icono, el nombre y la acción principal. Admite hasta 15 por página en pantalla ancha y 8 en estrecha.
- **Barra inferior.** Los botones ajustan su tamaño según el espacio disponible y pasan a mostrar solo el icono en el tamaño mínimo.
- **Luces.** Ficha apaisada con brillo grande, temperatura de color, color actual y favoritos según las funciones de la bombilla.
- **Reloj.** Abre directamente en Alarmas y destaca la próxima. Calendario, Recordatorios y Tiempo siguen en la barra superior.
- **Volumen.** Altavoz junto al micrófono, con barra de nivel, botón para silenciar e icono de estado.

## 0.1.15

- **Accesos rápidos.** Ajustes muestra una lista con **Añadir acceso** arriba y **Probar** y **Editar** en cada fila. La ficha permite cambiar el destino, mostrar el acceso en la barra inferior o eliminarlo.
- **YouTube.** Cada acceso permite elegir entre abrir la web con la sesión del navegador o usar el reproductor de Upic.
- **Tiempo.** El borde rodea toda la tarjeta y las cinco filas de la previsión comparten el mismo fondo.

## 0.1.14

- **Tiempo.** Desde Reloj puedes elegir la localidad y los espacios de la tarjeta. El fondo cambia con el tiempo actual, la vista se adapta al espacio y el detalle muestra mínimas, máximas y lluvia para cinco días.
- **Apariencia.** Encuadre y oscurecimiento para fotos propias, fondo que cambia con la hora y transparencia compartida por las tarjetas y la barra inferior.
- **Ahorro de energía.** Reposo por inactividad y reactivación con un toque. En quioscos compatibles, Upic puede apagar la retroiluminación.
- **Cabecera.** Indicadores translúcidos de Voz, Wi-Fi, Ethernet, Bluetooth y batería cuando el sistema la detecta.
- **YouTube.** El acceso de la barra inferior abre YouTube directamente en el mismo perfil del navegador, con la sesión iniciada en ese perfil.

## 0.1.13

- **Reloj.** Alarmas con una vista renovada, calendario con agenda del día y citas con hora opcional.
- **Recordatorios.** Avisos con fecha y hora que se pueden crear desde el calendario. Upic conserva los avisados.
- **Luces.** Los favoritos ofrecen luz Cálida, Neutra y Fría dentro del rango de la bombilla.
- **Cámaras en la Pi.** El instalador de go2rtc compila el parche de movimiento de la Xiaomi 2K Pro, conserva la configuración y restaura el ejecutable anterior si falla la actualización.

## 0.1.12

- **Luces.** La ficha muestra el color leído, sus controles y los colores preferidos. Incluye Blanco y permite guardar colores propios.
- **Cámaras.** Las tarjetas ofrecen vista previa bajo demanda. El monitor de cámaras se puede activar en Ajustes y abrir en una segunda pantalla.
- **Movimiento de cámaras.** El visor ofrece flechas para la Xiaomi 2K Pro cuando el go2rtc local incluye el soporte de movimiento. Cada toque mueve la cámara un paso.
- **Tarjetas.** Cada espacio guarda su orden. El refresco del panel mantiene un solo temporizador.

## 0.1.10

- **Shelly local.** El asistente descubre enchufes y salidas de relé compatibles de Shelly Gen2 en adelante. La tarjeta muestra las mediciones eléctricas disponibles y su historial de 24 horas o 7 días.
- **Instalador de la Raspberry Pi.** Prepara un entorno virtual o reutiliza el activo. Instala y comprueba `python-miio` y las dependencias de Shelly antes de configurar el arranque con ese mismo Python.

## 0.1.9

- **Bluetooth.** Upic puede detectar y probar el reloj Xiaomi LYWSD02MMC (`miaomiaoce.sensor_ht.o2`) con el adaptador Bluetooth del PC en Windows. En Raspberry Pi OS, la lectura usa BlueZ.
- **Sensores.** Ajustes muestra las lecturas elegidas para la cabecera con las opciones **Añadir lectura**, **Editar** y **Quitar**. La cabecera muestra las lecturas que se guardan desde esa ficha.

## 0.1.8

- **Cámaras.** Ajustes → Integraciones permite instalar y arrancar go2rtc en Raspberry Pi OS, abrir su configuración y añadir una cámara en Upic. El flujo se puede probar con un visor simulado.
- **Registro.** Ajustes muestra los errores, avisos e información de la sesión, con filtros, hora y contador de repeticiones. El registro usa mensajes predefinidos sin credenciales.
- **Dispositivos.** El asistente muestra todos los tipos de tarjeta y distingue cuáles están disponibles para la integración elegida.
- **Rendimiento.** El panel muestra las lecturas disponibles después de una espera limitada, da prioridad a las órdenes y espacia los reintentos de equipos sin conexión. Las tarjetas conservan el foco al actualizarse.

## 0.1.7

- **Dispositivos.** El asistente permite empezar por Luz, Enchufe, Cámara, Interruptor o Puerta de garaje. Las integraciones pueden declarar tipos y acciones para sus tarjetas.
- **Garaje.** La ficha muestra el estado del controlador, habilita las maniobras disponibles y pide confirmación al abrir o cerrar.
- **Bluetooth.** Indicador junto a Wi-Fi y acceso al emparejamiento del sistema. Los relojes Xiaomi compatibles tienen una tarjeta con temperatura, humedad e historial por dispositivo.

## 0.1.6

- **Consumo en la demo.** El enchufe Mesa muestra sus lecturas también en configuraciones anteriores. Los enchufes sin lecturas indican ese estado en la ficha.

## 0.1.5

- **Puerto local.** Upic, la demo y el instalador de arranque de la Pi usan el puerto fijo 8080 por defecto.

## 0.1.4

- **Historial.** Toca un sensor para consultar su gráfica de 24 horas o 7 días. Las fichas con medidor muestran sus lecturas eléctricas y la misma gráfica con selector de lectura y periodo.

## 0.1.3

- **Luces y enchufes.** Las fichas incorporan preajustes, modos de luz y controles del enchufe según el modelo. Los dispositivos Matter muestran las lecturas eléctricas asociadas cuando la conexión las expone.

## 0.1.2

- **Accesos rápidos.** Elige una aplicación de Upic, una página web o un ejecutable del equipo. Usa **Probar** antes de guardar y decide si también aparece en la barra inferior.

## 0.1.1

- **Inicio y voz.** Arranque de Upic y Chromium con el escritorio de la Pi. La voz recupera el micrófono configurado y reintenta si la entrada de audio tarda en estar disponible.
- **Tarjetas.** Fichas de luz y enchufe con funciones según el modelo, lecturas de consumo cuando el equipo las expone y controles de directo en las cámaras.
- **Escenas.** Acciones sobre luces y enchufes, con acceso desde la barra inferior y por voz.
- **Ajustes.** Selector general Demo/Real, búsqueda Xiaomi MIoT desde el asistente y cambio de conexión en dispositivos guardados.
- **Multimedia y red.** Flecha para volver y X para cerrar Multimedia. El panel local admite el puerto HTTP 80 cuando el sistema permite usarlo.
- **Wi-Fi y LAN.** Estado y direcciones IPv4 e IPv6 por adaptador, con acceso al gestor de conexiones y actualización al volver al panel.
- **Pantalla táctil.** Teclado en pantalla para texto, contraseñas y números al tocar un campo editable de Upic.

## 0.1.0

Primera versión numerada.

- **Dispositivos.** El mismo asistente configura luces, enchufes y cámaras. Las cámaras anteriores conservan sus identificadores y sus espacios.
- **Integraciones.** Una conexión go2rtc puede servir a varias cámaras, igual que una cuenta Tapo o un controlador Matter pueden compartir su configuración con varios dispositivos.
- **Voz.** La palabra de activación se puede elegir y calibrar en Ajustes. La clave de OpenAI se puede guardar en el servidor desde el propio panel.
- **Panel.** Incluye accesos rápidos, sensores configurables, información de la Pi, Multimedia, alarmas y calendario.
