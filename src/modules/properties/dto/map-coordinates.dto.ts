import { Validate, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';

@ValidatorConstraint({ name: 'isNormalizedPolygon' })
export class IsNormalizedPolygonConstraint implements ValidatorConstraintInterface {
  validate(points: unknown): boolean {
    if (!Array.isArray(points) || points.length < 3) return false;
    return points.every(
      (point) =>
        Array.isArray(point) &&
        point.length === 2 &&
        point.every((coordinate) => typeof coordinate === 'number' && coordinate >= 0 && coordinate <= 1),
    );
  }

  defaultMessage(): string {
    return 'points must contain at least 3 [x, y] pairs with values between 0 and 1';
  }
}

// Floor-plan overlay polygon, normalized 0-1 relative to the plan image so the
// shape survives any render size. Example: { "points": [[0.1, 0.2], [0.3, 0.2], [0.3, 0.5]] }
export class MapCoordinatesDTO {
  @Validate(IsNormalizedPolygonConstraint)
  points!: number[][];
}
