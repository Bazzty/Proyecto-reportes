<?php

namespace Database\Seeders;

use App\Models\Zone;
use App\Services\ZoneResolver;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use RuntimeException;

class ZoneSeeder extends Seeder
{
    public function run(): void
    {
        $path = $this->path();

        if (! is_file($path)) {
            throw new RuntimeException("No se encontró {$path}; es necesario para sembrar las zonas del heatmap.");
        }

        $data = json_decode(file_get_contents($path), true);

        // Un archivo truncado, mal mergeado o sin features no debe tocar la BD: el paso final borra las
        // zonas que no están en el archivo, y con una lista vacía las borraría todas.
        if (! is_array($data) || ! is_array($data['features'] ?? null) || $data['features'] === []) {
            throw new RuntimeException("{$path} no es un GeoJSON válido con features; no se modificaron las zonas.");
        }

        // Todo o nada: si algo falla a mitad de camino no quedan zonas a medio actualizar.
        DB::transaction(fn () => $this->sync($data['features']));
    }

    private function sync(array $features): void
    {
        $used = [];

        foreach ($features as $feature) {
            $name = $feature['properties']['name'] ?? null;
            $type = $feature['properties']['type'] ?? null;

            if ($name === null || $type === null || empty($feature['geometry'])) {
                throw new RuntimeException('Feature inválido en zones.geojson: requiere properties.name, properties.type y geometry.');
            }

            $slug = $this->uniqueSlug(Str::slug($name), $type, $used);

            $zone = new Zone(['boundary' => $feature['geometry']]);

            // La caja envolvente se calcula aquí y no solo en el hook del modelo: DatabaseSeeder usa
            // WithoutModelEvents, así que con `db:seed` los eventos del modelo no se disparan.
            Zone::updateOrCreate(
                ['slug' => $slug],
                [
                    'name' => $name,
                    'type' => $type,
                    'boundary' => $feature['geometry'],
                    'area' => $this->area($feature['geometry']),
                ] + $zone->boundingBox()
            );
        }

        // Elimina zonas que ya no están en el archivo; sus reportes quedan sin zona (re-ejecutar zones:assign).
        Zone::whereNotIn('slug', array_keys($used))->delete();

        // Recalcula la zona de los reportes existentes (las filas borradas/recreadas dejan zone_id en NULL).
        app(ZoneResolver::class)->assignToReports();
    }

    protected function path(): string
    {
        return database_path('data/zones.geojson');
    }

    /**
     * @param  array<string, bool>  $used
     */
    private function uniqueSlug(string $base, string $type, array &$used): string
    {
        $slug = $base;

        if (isset($used[$slug])) {
            $slug = $base.'-'.$type;
        }

        $i = 2;
        while (isset($used[$slug])) {
            $slug = $base.'-'.$type.'-'.$i++;
        }

        $used[$slug] = true;

        return $slug;
    }

    private function area(array $geometry): float
    {
        $coordinates = $geometry['coordinates'] ?? [];
        $polygons = ($geometry['type'] ?? null) === 'Polygon' ? [$coordinates] : $coordinates;

        $total = 0.0;
        foreach ($polygons as $polygon) {
            if (($polygon[0] ?? []) !== []) {
                $total += $this->ringArea($polygon[0]);

                // Los anillos siguientes son huecos.
                foreach (array_slice($polygon, 1) as $hole) {
                    $total -= $this->ringArea($hole);
                }
            }
        }

        return round($total, 4);
    }

    private function ringArea(array $ring): float
    {
        $count = count($ring);
        if ($count < 3) {
            return 0.0;
        }

        $sum = 0.0;
        for ($i = 0; $i < $count - 1; $i++) {
            $x1 = (float) $ring[$i][0];
            $y1 = (float) $ring[$i][1];
            $x2 = (float) $ring[$i + 1][0];
            $y2 = (float) $ring[$i + 1][1];
            $sum += ($x1 * $y2) - ($x2 * $y1);
        }

        $degreesSquared = abs($sum) / 2;
        $kmPerDegreeLat = 110.57;
        $kmPerDegreeLng = 111.32 * cos(deg2rad((float) $ring[0][1]));

        return $degreesSquared * $kmPerDegreeLat * $kmPerDegreeLng;
    }
}
