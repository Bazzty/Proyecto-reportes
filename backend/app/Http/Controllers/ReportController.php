<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\FormatsReports;
use App\Models\Report;
use App\Services\PhotoMetadataStripper;
use App\Services\ZoneResolver;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class ReportController extends Controller
{
    use FormatsReports;

    // Topes duros (los más recientes) para que un listado no crezca sin límite; sin paginar para no romper APKs instalados.
    private const INDEX_LIMIT = 2000;

    private const USER_REPORTS_LIMIT = 500;

    private const HEATMAP_LIMIT = 5000;

    public function index(Request $request)
    {
        // index y show son rutas públicas: el guard por defecto (web) no lee el Bearer.
        $uid = $request->user('sanctum')?->id;
        // El mapa público muestra solo reportes validados; el autor ve además los suyos pendientes,
        // para no perder de vista el que acaba de enviar mientras espera moderación.
        $reports = $this->withReportData(Report::query(), $uid)
            ->with('user:id,name')
            ->where(fn ($q) => $q->where('validation_status', 'valido')
                ->when($uid, fn ($q) => $q->orWhere(fn ($q) => $q
                    ->where('user_id', $uid)
                    ->where('validation_status', 'pendiente'))))
            ->latest()->latest('id')->limit(self::INDEX_LIMIT)->get();

        return response()->json($reports->map(fn (Report $report) => $this->formatReport($report, $uid)));
    }

    public function show(Request $request, int $id)
    {
        $user = $request->user('sanctum');
        $uid = $user?->id;
        $report = $this->withReportData(Report::query(), $uid)->findOrFail($id);

        // Los reportes no validados no son visibles públicamente (sí para el dueño o un admin).
        if (! $report->isVisibleTo($user)) {
            abort(404);
        }

        // A un admin se le devuelve además el historial (quién moderó y quién cambió el estado): el panel
        // refresca la tarjeta con este endpoint y, sin esos campos, el historial quedaba desactualizado.
        if ($user?->isAdmin()) {
            $report->load(['validatedBy:id,name', 'statusUpdatedBy:id,name']);

            return response()->json($this->formatAdminReport($report, $uid));
        }

        return response()->json($this->formatReport($report, $uid));
    }

    public function store(Request $request, ZoneResolver $zones, PhotoMetadataStripper $stripper)
    {
        $data = $request->validate([
            'description' => 'required|string|max:1000',
            'latitude' => 'required|numeric|between:-90,90',
            'longitude' => 'required|numeric|between:-180,180',
            'category_id' => 'required|integer|exists:categories,id',
            'photo' => 'required|file|mimes:jpeg,jpg,png,webp,gif|max:5120',
            'client_uuid' => 'nullable|uuid',
        ]);

        $uid = $request->user()->id;
        $clientUuid = $data['client_uuid'] ?? null;

        // Idempotencia: si el reporte ya fue creado con este client_uuid (reintento
        // de la cola offline), devolvemos el existente en lugar de duplicarlo.
        if ($clientUuid !== null) {
            $existing = $this->withReportData(Report::query(), $uid)
                ->where('user_id', $uid)
                ->where('client_uuid', $clientUuid)
                ->first();

            if ($existing) {
                return response()->json($this->formatReport($existing, $uid), 200);
            }
        }

        $path = $this->storePhoto($request->file('photo'), $stripper);

        try {
            // Todo reporte nace pendiente (también el de un administrador): solo es público
            // cuando alguien lo aprueba desde el panel de administración.
            $report = Report::create([
                'validation_status' => 'pendiente',
                'user_id' => $request->user()->id,
                'client_uuid' => $clientUuid,
                'category_id' => $data['category_id'],
                'zone_id' => $zones->resolve((float) $data['latitude'], (float) $data['longitude'])?->id,
                'description' => $data['description'],
                'latitude' => $data['latitude'],
                'longitude' => $data['longitude'],
                'photo_path' => $path,
                'status' => 'Pendiente',
            ]);
        } catch (UniqueConstraintViolationException $exception) {
            if ($clientUuid === null) {
                throw $exception;
            }

            // Carrera: otro request con el mismo client_uuid del mismo usuario lo creó primero.
            // Se descarta la foto recién subida y se devuelve el reporte existente.
            Storage::disk('public')->delete($path);
            $report = Report::where('user_id', $uid)->where('client_uuid', $clientUuid)->firstOrFail();
        } catch (\Throwable $exception) {
            // Cualquier otro fallo al insertar deja la foto sin reporte: se borra.
            Storage::disk('public')->delete($path);

            throw $exception;
        }

        $report = $this->withReportData(Report::query(), $uid)->findOrFail($report->id);

        return response()->json($this->formatReport($report, $uid), 201);
    }

    /**
     * Guarda la foto en el disco público sin metadatos (EXIF con el GPS del teléfono, XMP, IPTC),
     * porque las fotos de los reportes validados son públicas. Nunca se guardan los bytes originales:
     * un JPEG se limpia sin re-codificar; cualquier otra imagen (o un JPEG que no se pueda recorrer)
     * se re-codifica como JPEG con GD. Si tampoco se puede, se rechaza con 422.
     */
    private function storePhoto(UploadedFile $photo, PhotoMetadataStripper $stripper): string
    {
        $bytes = (string) file_get_contents($photo->getRealPath());

        $clean = $photo->getMimeType() === 'image/jpeg' ? $stripper->stripJpeg($bytes) : null;
        $clean ??= $stripper->reencodeAsJpeg($bytes);

        if ($clean === null) {
            throw ValidationException::withMessages([
                'photo' => 'No se pudo procesar la foto. Envía una imagen JPEG o PNG válida de hasta 16 megapíxeles.',
            ]);
        }

        $path = 'photos/'.Str::random(40).'.jpg';
        Storage::disk('public')->put($path, $clean);

        return $path;
    }

    public function userReports(Request $request)
    {
        $uid = $request->user()->id;
        $reports = $this->withReportData($request->user()->reports(), $uid)
            ->with('user:id,name')
            ->latest()->latest('id')->limit(self::USER_REPORTS_LIMIT)->get();

        return response()->json($reports->map(fn (Report $report) => $this->formatReport($report, $uid)));
    }

    public function updateStatus(Request $request, int $id)
    {
        $data = $request->validate([
            'status' => ['required', Rule::in(['Pendiente', 'En Progreso', 'Resuelto'])],
        ]);

        $adminId = $request->user()->id;

        // Lectura, chequeo y escritura bajo un mismo bloqueo de fila: si otro admin modera el
        // reporte (p. ej. lo devuelve a pendiente) mientras tanto, este request ve el estado nuevo.
        $report = DB::transaction(function () use ($id, $data, $adminId) {
            $report = Report::whereKey($id)->lockForUpdate()->firstOrFail();

            // Solo se cambia el estado de un reporte validado (no rechazado ni pendiente de validación).
            if ($report->validation_status !== 'valido') {
                abort(409, 'Solo se puede cambiar el estado de un reporte validado.');
            }

            $report->status = $data['status'];
            $report->status_updated_by = $adminId;
            $report->status_updated_at = now();
            $report->save();

            return $report;
        });

        $uid = $request->user()->id;
        $report = $this->withReportData(Report::query(), $uid)->with('statusUpdatedBy:id,name')->findOrFail($report->id);

        // Solo lo llaman administradores: se devuelve también quién y cuándo cambió el estado,
        // para que el panel actualice el historial de la tarjeta sin recargar.
        return response()->json(array_merge($this->formatReport($report, $uid), $this->formatStatusUpdate($report)));
    }

    /**
     * Huella de lo que muestran /reports, /reports/heatmap y /user/reports: cambia al crear, moderar
     * o cambiar de estado un reporte (updated_at) y al confirmar o quitar una confirmación. Son dos
     * agregados sobre índices, mucho más baratos que los listados completos que la app pide cada 5 s.
     */
    public function version(Request $request)
    {
        // Suma de timestamps y de zone_id: detectan lo que COUNT/MAX no ven (dos cambios en el mismo
        // segundo, o `zones:assign`, que cambia zone_id sin tocar updated_at).
        $epoch = DB::getDriverName() === 'sqlite'
            ? "CAST(strftime('%s', updated_at) AS INTEGER)"
            : 'UNIX_TIMESTAMP(updated_at)';
        // Solo lo que quien pregunta puede ver: los validados y, con sesión, los propios (pendientes o
        // rechazados, que muestra /user/reports). Un reporte pendiente ajeno no cambia la huella, así
        // que no obliga a todos los clientes a volver a descargar los listados ni revela que existe.
        $uid = $request->user('sanctum')?->id;
        $reports = DB::table('reports')
            ->where(fn ($q) => $q->where('validation_status', 'valido')
                ->when($uid, fn ($q) => $q->orWhere('user_id', $uid)))
            ->selectRaw(
                "COUNT(*) as total, MAX(id) as max_id, MAX(updated_at) as updated, SUM(COALESCE(zone_id, 0)) as zones, SUM(COALESCE($epoch, 0)) as epochs"
            )->first();
        $confirmations = DB::table('confirmations')->selectRaw('COUNT(*) as total, MAX(id) as max_id')->first();

        return response()->json([
            'version' => sha1(json_encode([
                (int) $reports->total, (int) $reports->max_id, (string) $reports->updated,
                (int) $reports->zones, (int) $reports->epochs,
                (int) $confirmations->total, (int) $confirmations->max_id,
            ])),
        ]);
    }

    public function heatmap()
    {
        // Filas planas con join: evita hidratar modelos (y el GeoJSON de cada zona) en un endpoint público.
        $points = DB::table('reports')
            ->leftJoin('zones', 'zones.id', '=', 'reports.zone_id')
            ->where('reports.validation_status', 'valido')
            ->orderByDesc('reports.id')
            ->limit(self::HEATMAP_LIMIT)
            ->get(['reports.latitude', 'reports.longitude', 'zones.id as zone_id', 'zones.name as zone_name']);

        return response()->json($points->map(fn ($point) => [
            'latitude' => (float) $point->latitude,
            'longitude' => (float) $point->longitude,
            'zone' => $point->zone_id !== null
                ? ['id' => (int) $point->zone_id, 'name' => $point->zone_name]
                : null,
        ]));
    }
}
