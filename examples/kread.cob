      *> kread: read a topic like a sequential file until AT END and
      *> copy it to a text file.  Which topic is decided at run time:
      *> ASSIGN TO ORDERSIN is mapped by the environment, e.g.
      *>   export DD_ORDERSIN="Kafka:orders"
      *> so the same program can read a disk file or a topic.
       IDENTIFICATION DIVISION.
       PROGRAM-ID. KREAD.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT ORDERS-IN  ASSIGN TO ORDERSIN
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-IN-STATUS.
           SELECT REPORT-OUT ASSIGN TO "received.txt"
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-OUT-STATUS.
       DATA DIVISION.
       FILE SECTION.
       FD  ORDERS-IN.
       01  IN-REC                 PIC X(80).
       FD  REPORT-OUT.
       01  OUT-REC                PIC X(80).
       WORKING-STORAGE SECTION.
       01  WS-IN-STATUS           PIC XX.
       01  WS-OUT-STATUS          PIC XX.
       01  WS-EOF                 PIC X VALUE "N".
       01  WS-COUNT               PIC 9(6) VALUE 0.
       PROCEDURE DIVISION.
           OPEN INPUT ORDERS-IN
           IF WS-IN-STATUS NOT = "00" AND NOT = "05"
               DISPLAY "open input failed: " WS-IN-STATUS
               STOP RUN RETURNING 8
           END-IF
           OPEN OUTPUT REPORT-OUT
           PERFORM UNTIL WS-EOF = "Y"
               READ ORDERS-IN
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END
                       WRITE OUT-REC FROM IN-REC
                       ADD 1 TO WS-COUNT
               END-READ
               IF WS-IN-STATUS NOT = "00" AND NOT = "10"
                   DISPLAY "read failed: " WS-IN-STATUS
                   STOP RUN RETURNING 8
               END-IF
           END-PERFORM
           CLOSE ORDERS-IN
           IF WS-IN-STATUS NOT = "00"
               DISPLAY "close failed: " WS-IN-STATUS
               STOP RUN RETURNING 8
           END-IF
           CLOSE REPORT-OUT
           DISPLAY "KREAD read " WS-COUNT " records"
           STOP RUN.
